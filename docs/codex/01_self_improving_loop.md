# Codex 依頼書 #01 — Self-Improving Skill Loop (P0)

> 出典: Zenn sonicgarden「Claude Code 自己改善」(#11) + Implicit feedback
> Architect: Opus / Builder: Codex
> 優先度: **P0（即時）**
> 関連: `docs/architecture/README.md`、依頼書 #02（decision log を共有）

---

## 0. 前提・適応（Codex は着手前に必ず実施）

このタスクは **Hermes リポジトリ**（schedule-mvp ではない）で行う。本書の抽象パスを実在パスに対応付けるため、着手前に以下を調査し、`MAPPING.md` に記録してから実装すること。

1. session log の実体の場所と形式（例: `~/.claude/projects/**/*.jsonl`、または Hermes 独自のセッションストア）。
2. 既存スキルの置き場と SKILL.md の frontmatter スキーマ規約（AGENTS.md を読む）。
3. cron / scheduled job の登録方法（Hermes の job 定義形式）。
4. `brain/queue/` の実在有無。無ければ §3 のステージを新規作成。

**着手不能な不明点は推測せず、`MAPPING.md` に TODO として明示し、最小の前提で進める。**

---

## 1. 目的

Session log から失敗シグナルを自動抽出し、スキル改善を「起票 → 修正 → 3ゲート → PR」の自律ループに乗せる。人間のレビューコストを逓減させる。

## 2. 非目標

- スキルへの**自動 push / 自動 merge は禁止**。出力は必ず PR まで。
- session log の本文を外部送信しない（ローカル/既定モデル内で完結）。
- 既存スキルの大規模リファクタ禁止。

---

## 3. アーキテクチャ

3ステージ + 横断の implicit feedback 検出。

```
                ┌──────────────── Stage 1: DISCOVERY (cron 週次) ───────────────┐
 session logs ─▶│ scan(直近N日) → 失敗シグナル抽出 → クラスタリング → dedup     │
                │             → brain/queue/inbox/ に Issue 起票               │
                └──────────────────────────────┬───────────────────────────────┘
                                                ▼
                ┌──────────────── Stage 2: TRIAGE (Wちゃん, per-Issue) ────────┐
                │ Issue を読む → 対象 SKILL.md 特定 → 修正 diff を生成（commit  │
                │ せずパッチとして保持）                                         │
                └──────────────────────────────┬───────────────────────────────┘
                                                ▼
                ┌──────────────── Stage 3: GATE (3ゲート直列) ─────────────────┐
                │ (a) verify-diff → (b) skill-review → (c) publicity-review    │
                │  全通過 → PR 作成 / いずれか不通過 → Issue に差し戻し+理由     │
                └──────────────────────────────────────────────────────────────┘
```

### 3.1 ファイル構成（提案。実在規約に合わせて調整可）

```
brain/selfimprove/
  discovery.py          # Stage 1: ログscan + シグナル抽出 + 起票
  signals.py            # シグナル定義と検出器（明示 + implicit）
  triage.py             # Stage 2: Issue→SKILL.md パッチ生成（Wちゃん呼び出し）
  gates/
    verify_diff.py      # (a) 構文/スコープ/frontmatter検証
    skill_review.py     # (b) LLMレビュー: 妥当性・回帰リスク
    publicity_review.py # (c) 機密/PII/ポリシー検証
  pr.py                 # 全ゲート通過時の PR 作成
  config.yaml           # 閾値・対象ディレクトリ・cron間隔
brain/queue/inbox/      # 起票先（Issue ファイル）
brain/log/decisions/    # 共通 decision log（依頼書#02と共有）
```

---

## 4. データスキーマ

### 4.1 Issue ファイル `brain/queue/inbox/SI-<date>-<seq>.md`

```yaml
---
id: SI-2026-0621-001
created: 2026-06-21
source: selfimprove/discovery
signal_type: user_correction        # §4.2 のいずれか
target_skill: x_knowledge_spiral    # 推定対象スキル（不明なら null）
confidence: 0.72                    # 0.0–1.0
evidence:
  - session: <session_id>
    ts: 2026-06-19T11:04:00+09:00
    excerpt: "そうじゃなくて、scoreは6軸で…"   # 機密マスキング後
hypothesis: "SKILL.md に6軸スコアの定義リンクが無く再指示が発生。定義節を追加すべき"
status: open    # open|triaging|gated|pr_open|merged|rejected
links:
  pr: null
  duplicate_of: null
---
（自由記述: シグナルの背景・関連セッション）
```

### 4.2 失敗シグナル種別（`signals.py`）

| signal_type | 検出ヒューリスティック | 重み初期値 |
|---|---|---|
| `user_correction` | 訂正語（違う/そうじゃない/ではなく）、直後の再指示 | 高 |
| `tool_error` | 同一ツールの連続失敗、エラー後の手戻り | 高 |
| `repeat_prompt` | 短時間内の同義リプロンプト（言い換え反復） | 中 |
| `permission_friction` | 権限拒否 → ユーザー迂回指示 | 中 |
| `implicit_stress` | メッセージ間隔の急増・放棄・トーン変化（明示指示なし）※ Implicit feedback(P1) | 低→学習 |

- 抽出は **ヒューリスティック1次フィルタ → 既定ローカルモデルで分類**の2段。外部API不要。
- `implicit_stress` は明示シグナルが無い箇所からストレス点を拾う独立検出器。同じ Issue パイプラインに `signal_type: implicit_stress` で合流。

### 4.3 Decision log への追記（依頼書#02と同一ファイル）
各 Issue の起票・ゲート結果を `brain/log/decisions/YYYY-MM-DD.jsonl` に1行追記（`kind: "selfimprove"`）。

---

## 5. 処理フロー詳細

### Stage 1 Discovery（cron 週次・週1回）
1. 直近 N 日（既定7日、`config.yaml`）の session log を列挙。
2. 各セッションを `signals.py` で走査 → シグナル候補抽出（マスキング込み）。
3. 対象スキル/ドメインでクラスタリング。1クラスタ = 1 Issue 候補。
4. **dedup**: `brain/queue/inbox/` の open Issue と照合（target_skill + signal_type + 類似度）。重複は `duplicate_of` を張って起票しない。
5. confidence が閾値（既定0.5）以上のみ起票。

### Stage 2 Triage（per-Issue, Wちゃん）
1. Issue を読み `target_skill` の SKILL.md を特定（null なら候補提示し status=triaging で保留）。
2. 修正パッチを生成。**スコープは対象スキル1ファイル＋関連最小**に限定。
3. パッチは commit せずファイルに保持し status=gated へ。

### Stage 3 Gate（直列・1つでも不通過なら差し戻し）
- **(a) verify-diff**: パッチが clean に適用できる / スコープ逸脱なし / SKILL.md frontmatter がスキーマ妥当 / lint 通過。
- **(b) skill-review**: LLM レビュー。「シグナルに実際に対処しているか」「回帰リスク」「スキル記法規約遵守」。NG 理由を Issue に追記。
- **(c) publicity-review（安全ゲート・最重要）**: パッチ本文に session log 由来の機密・PII・社内固有情報・秘密情報が混入していないか。トーン/ポリシー適合。1件でも検出で**即不通過**。
- 全通過 → `pr.py` が PR 作成、Issue status=pr_open、`links.pr` 記録。人間が merge（または別途の auto-merge ポリシーがあれば low-risk のみ）。

---

## 6. 受け入れ基準（テスト）

Codex は以下を満たすテストを同梱すること。

1. **Discovery**: 既知の訂正パターンを含む fixture ログ → 正しい `signal_type` の Issue が1件起票される。
2. **Dedup**: 同一シグナルの2回目スキャンで重複 Issue が起票されない（`duplicate_of` が張られる）。
3. **Triage スコープ**: 生成パッチが対象スキル外のファイルを変更しない。
4. **Gate verify-diff**: frontmatter スキーマ違反パッチが不通過になる。
5. **Gate publicity-review（必須）**: PII/秘密を含む fixture パッチが**必ず**不通過になる（false negative ゼロをテストで保証）。
6. **No auto-push**: ループ完了後、対象ブランチに直接 commit が無い（PR のみ）。
7. **Decision log**: 各実行が `decisions/*.jsonl` に追記される。

---

## 7. ロールアウト

1. discovery を **dry-run モード**（起票せずレポート出力）で1週間。誤検出率を確認。
2. 起票を有効化、triage+gate は手動トリガで開始。
3. cron 週次を有効化。PR の merge は当面すべて人間。
4. 安定後に low-risk Issue（confidence高・1ファイル・publicity通過）の auto-merge を検討。

## 8. リスクと緩和

| リスク | 緩和 |
|---|---|
| 機密混入 | publicity-review 必須＋テストで false negative ゼロ保証 |
| 誤検出による Issue 氾濫 | confidence 閾値 + dedup + dry-run 期間 |
| スキル劣化 | PR 必須・3ゲート・delta 監視（#02連携） |
| ログ形式が将来変わる | scan を §0 の MAPPING 経由で疎結合化 |

## 9. config.yaml（初期値）

```yaml
discovery:
  scan_days: 7
  cron: "weekly"
  confidence_threshold: 0.5
  dry_run: true            # 初期は true
gates:
  publicity:
    fail_closed: true      # 判定不能時は不通過
output:
  inbox: brain/queue/inbox
  decision_log: brain/log/decisions
```

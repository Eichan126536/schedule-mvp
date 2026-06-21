# Brain/Hermes 強化アーキテクチャ — P0/P1 設計

> 出典: 「最近3日間の高得点記事活用計画」
> 設計担当: Opus Architect / 実装担当: Codex Builder
> 対象: Brain（記事インテリジェンス）＋ Hermes（自律エージェント基盤）
> 注意: 本設計は schedule-mvp リポジトリ**外**の Brain/Hermes リポジトリに対する設計成果物。本ファイル群は設計のハンドオフ用に置いている。

---

## 0. なぜこの2つか（ROI）

| 施策 | 投資 | リターン | 効く軸 |
|---|---|---|---|
| **P0 Self-improving loop** | cron 1本＋3ゲート | スキル品質が自動改善 → 人間レビューコストが逓減 | 品質・人的コスト |
| **P1 Council architecture** | juror 2 + judge 1 の判定層 | triage の sonnet コストを local-qwen+flash で代替 → 推論コスト大幅減 | 金銭・推論コスト |

両者は独立にビルド可能だが、**ログ／判定の記録基盤を共有**する（後述の `brain/queue` と decision log）。先に P1 のロギングを敷くと、P0 の discovery が読む素材が増える相乗効果がある。

---

## 1. システムコンテキスト

```
                      ┌──────────────────────────────────────────┐
                      │              Hermes (cron基盤)            │
                      │   AGENTS.md / SKILL.md / scheduled jobs   │
                      └──────────────────────────────────────────┘
                                         │
        ┌────────────────────────────────┼────────────────────────────────┐
        ▼                                 ▼                                 ▼
  ┌───────────┐  Scout            ┌───────────┐  Analyst          ┌───────────┐  Briefer
  │  Dちゃん   │ ───── raw ─────▶ │  Fちゃん   │ ──── scored ────▶ │  Wちゃん   │ ──▶ Obsidian/PR
  │  collect  │                  │  COUNCIL  │  (+score delta)   │  brief    │
  └───────────┘                  └─────┬─────┘                   └─────┬─────┘
   idle_collect /                      │ P1                            │
   x_knowledge_spiral                  ▼                               ▼
                              local-qwen ┐                    ┌────────────────────┐
                              deepseek-flash ┼ juror → judge   │  brain/queue/inbox  │◀── P0 discovery
                                          ┘  (sonnet, on       │  (Issue files)      │     (session log scan)
                                             disagreement)     └────────┬───────────┘
                                                                        │ P0 triage→gate
                                                                        ▼
                                                              SKILL.md 改善 PR
```

- **P1 Council** は Analyst（Fちゃん）内部の判定エンジン。Scout→Analyst→Briefer の3エージェント（ibuzovskyi）として Hermes スキル化し cron で連結。
- **P0 Self-improving loop** は系全体を横断し、session log から失敗シグナルを拾って `brain/queue/inbox` に Issue を起票 → Wちゃんが SKILL.md を修正 → 3ゲートを通して PR 化。

---

## 2. 共有概念（両仕様の前提）

### 2.1 キューのステージ（artifact handoff）
記事/タスクは JSON artifact としてステージ間を流れる。Codex は実在パスを既存リポジトリから確認して対応付けること。

```
brain/queue/
  inbox/      # Scout が投入した raw candidate / P0 が起票した改善 Issue
  scored/     # Council 判定済み（score + route + delta）
  briefed/    # Briefer 出力済み（Obsidian反映 or PR化済み）
```

### 2.2 Decision Log（共通ログ）
Council の全判定と、各スキル実行の結果を追記専用ログに残す。P0 discovery と P1 bench の両方がこれを読む。

```
brain/log/decisions/YYYY-MM-DD.jsonl
```

1行 = 1判定。スキーマは各仕様で定義（juror verdicts / judge verdict / final / cost / latency）。

### 2.3 6軸スコア + delta（horizon_trade_x, P1）
既存の6軸スコアに、**前回ループとの delta** を必ず記録する。スコア上昇記事と下降記事を分別し、ループ品質（IC/ICIR 相当）を測る指標とする。delta 算出は Council 出力（§ P1）に内蔵。

### 2.4 エージェント役割マップ
| キャラ | 役割 | 由来 | 主担当 |
|---|---|---|---|
| Dちゃん | Scout（収集） | ibuzovskyi #3 | idle_collect / x fetch |
| Fちゃん | Analyst（分析・採点） | ibuzovskyi #3 | **Council (P1)** |
| Wちゃん | Briefer（要約・起票・修正） | ibuzovskyi #3 | Obsidian / **P0 triage** |

---

## 3. ビルド順序（Codex への推奨シーケンス）

1. **共有基盤**: `brain/queue` ステージ確定 + `decisions/*.jsonl` ロガー（§2.2）。
2. **P1 Council**: juror→judge→delta→bench。`02_council_architecture.md`。
   - 先にこれを動かすと decision log が貯まり、P0 の素材になる。
3. **P0 Self-improving loop**: discovery→triage→3ゲート。`01_self_improving_loop.md`。
4. **3エージェント連結**: Scout→Analyst→Briefer を cron 化（P1依頼書の最終節）。

---

## 4. 非目標（両仕様共通）

- schedule-mvp（本リポジトリの PWA）への変更は**一切しない**。
- Box / 企業脳連携（#9）、図面SOP（#8）、ネットワーク最適化（#6）は本フェーズ対象外（P2/P3）。
- 既存スキルの大規模リファクタは禁止。追加と最小改修に留める。

---

## 5. 横断リスク

| リスク | 緩和 |
|---|---|
| session log に含まれる機密/PII が SKILL.md に混入 | P0 の **publicity-review ゲート**で必須チェック（§ P0 受け入れ基準） |
| 自動修正がスキルを劣化させる | 3ゲート + PR必須（自動 push 禁止）+ delta 監視 |
| Council の judge コストが想定超過 | 合議一致時は judge をスキップ（cheap path）+ bench で常時計測 |
| 実在リポジトリ構造と本設計のパス不一致 | 各依頼書「前提・適応」節で Codex に既存規約の調査を先行させる |

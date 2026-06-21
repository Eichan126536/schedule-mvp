# Codex 依頼書 #02 — Council Architecture (P1)

> 出典: exm7777「Council」(#1) + ibuzovskyi「3-agent」(#3) + horizon_trade_x「Loop Eng/score delta」(#2)
> Architect: Opus / Builder: Codex
> 優先度: **P1（今週）**
> 関連: `docs/architecture/README.md`、依頼書 #01（decision log を共有）

---

## 0. 前提・適応（Codex は着手前に必ず実施）

Hermes リポジトリで行う。着手前に調査し `MAPPING.md` に記録：

1. 現行 triage（local-qwen による記事採点）の実装位置と入出力形式。
2. **6軸スコア**の正確な定義（軸名・スケール）。本書は `axis_1..axis_6` と抽象化している。
3. local-qwen / deepseek-flash / sonnet（または pro）への呼び出し方（既存クライアント/エンドポイント）。
4. `brain/queue/` ステージと記事 artifact の形式。

不明点は推測せず `MAPPING.md` に TODO 明示。

---

## 1. 目的

現行 triage（単一 local-qwen）を**評議会方式**へ。安価な juror 2基（local-qwen + deepseek-flash）が独立採点し、合議が割れた時のみフロントティア（sonnet/pro）が審判。
→ sonnet を毎回使うコストを大幅削減しつつ精度を維持。さらに **score delta** を記録しループ品質を測る。

## 2. 非目標

- 全件で judge を呼ばない（合議一致時はスキップ＝cheap path がコスト削減の核）。
- 新規モデルの追加学習・fine-tune は行わない（推論合議のみ）。
- 既存スコアリングの軸定義は変えない（delta 追加のみ）。

---

## 3. アーキテクチャ

```
 article ─▶ ┌─────────── JURORS（並列・安価） ───────────┐
            │  local-qwen      → verdict_A (6軸 + route)  │
            │  deepseek-flash  → verdict_B (6軸 + route)  │
            └───────────────────┬─────────────────────────┘
                                ▼
                     ┌──── consensus? ────┐
              YES ◀──┤ |score差|≤τ かつ    ├──▶ NO
              (cheap)│  route一致         │   (escalate)
                     └────────────────────┘
                     │                         │
                     ▼                         ▼
              consensus verdict        JUDGE（sonnet/pro）
              （judgeコスト=0）         両 juror の rationale を見て裁定
                     │                         │
                     └──────────┬──────────────┘
                                ▼
                   final verdict + **score delta**（前回ループ比）
                                ▼
                 brain/queue/scored/  +  decision log 追記
```

### 3.1 ファイル構成（提案）

```
brain/council/
  jurors.py        # local-qwen / deepseek-flash を並列実行 → 構造化 verdict
  judge.py         # 合議不一致時のみ sonnet/pro 裁定
  consensus.py     # 一致判定（τ閾値・route一致）
  delta.py         # 前回ループとの score delta 算出・分別
  council.py       # オーケストレーション（juror→consensus→judge→delta→log）
  bench.py         # ゴールドセットで cost/accuracy ベンチ
  config.yaml      # 閾値・モデル・サンプリング率
brain/queue/scored/
brain/log/decisions/   # 依頼書#01と共有
brain/council/gold/    # ベンチ用ラベル付き記事
```

---

## 4. データスキーマ

### 4.1 Juror verdict（内部）
```json
{
  "juror": "local-qwen",
  "scores": {"axis_1": 8, "axis_2": 7, "...": "..."},
  "total": 45,
  "route": "keep|review|drop",
  "rationale": "…",
  "cost": {"tokens_in": 0, "tokens_out": 0, "usd": 0.0},
  "latency_ms": 0
}
```

### 4.2 Final verdict → `brain/queue/scored/<article_id>.json`
```json
{
  "article_id": "exm7777-council",
  "scores": {"axis_1": 8, "...": "..."},
  "total": 45,
  "route": "keep",
  "decided_by": "consensus|judge",
  "jurors": [ /* verdict_A, verdict_B */ ],
  "judge": null,                      // judge発火時のみ verdict
  "delta": {                          // §4.3
    "prev_total": 41, "delta_total": 4,
    "direction": "up", "per_axis": {"axis_1": 1, "...": "..."}
  },
  "cost_total_usd": 0.0,
  "loop_iter": 7
}
```

### 4.3 Score delta（horizon_trade_x）
- 同一記事の前回ループ total と比較し `delta_total` / `direction(up|down|flat)` / `per_axis` を算出。
- 上昇記事と下降記事を分別集計し、ループ品質指標（IC/ICIR 相当）として `bench.py` が集計。

### 4.4 Decision log `brain/log/decisions/YYYY-MM-DD.jsonl`（#01と共通）
1行に `{kind:"council", article_id, decided_by, total, delta_total, cost_total_usd, judge_fired:bool, latency_ms}`。

---

## 5. 処理フロー詳細（`council.py`）

1. **Jurors 並列実行**: local-qwen と deepseek-flash を同時に走らせ verdict_A/B 取得。
2. **Consensus 判定**（`consensus.py`）:
   - `|total_A - total_B| ≤ τ`（既定 τ=4）**かつ** `route_A == route_B` → 合議成立。両者平均を final、`decided_by=consensus`、judge コスト 0。
   - それ以外 → escalate。
   - **キャリブレーション用サンプリング**: 合議成立でも `sample_rate`（既定5%）で judge を呼び、合議の正しさを後検証（log のみ、finalは合議優先）。
3. **Judge**（`judge.py`、escalate 時）: sonnet/pro に記事＋両 juror の rationale を渡して裁定。`decided_by=judge`。
4. **Delta**（`delta.py`）: 前回ループ値と比較し delta を付与。
5. **永続化**: `brain/queue/scored/` に final、`decisions/*.jsonl` に1行追記。

---

## 6. ベンチマーク（`bench.py`）— 必須

評議会導入の妥当性を数値で示すため、以下を出力する CLI を用意：

- 入力: `brain/council/gold/` のラベル付き記事（人間 or sonnet-only ラベル）。
- 比較する3構成: **(A) sonnet-only（基準）**, **(B) juror2のみ（judge無し）**, **(C) council（本方式）**。
- 出力テーブル: 構成 × {accuracy（ラベル一致率）, judge発火率, 記事あたりコストUSD, p50/p95 latency}。

```
config   accuracy  judge_fire  $/article  p50ms  p95ms
A sonnet   0.91       100%       0.0180     1900   3200
B jurors   0.78         0%       0.0009      400    700
C council  0.89        18%       0.0042      520   2100   ← 目標域
```
（数値は様式例。実測で埋める）

**合格ライン（既定）**: council の accuracy ≥ sonnet-only − 0.03、かつ $/article ≤ sonnet-only × 0.35。未達なら τ / sample_rate を調整。

---

## 7. 3エージェント連結（ibuzovskyi）— Council を Analyst に組み込む

Scout→Analyst→Briefer を Hermes スキル化し cron 連結。

| 段 | キャラ | スキル | 入出力 |
|---|---|---|---|
| Scout | Dちゃん | 収集（idle_collect / x fetch） | → `queue/inbox` |
| **Analyst** | **Fちゃん** | **Council（本依頼書）** | `inbox` → `queue/scored` |
| Briefer | Wちゃん | 要約・Obsidian反映・起票 | `scored` → `queue/briefed` |

- cron は `Scout → Analyst → Briefer` を直列起動（各段は前段の出力ステージを入力にする疎結合）。
- 各スキルは SKILL.md 化。本依頼書では Analyst の中身（Council）を実装し、Scout/Briefer は**既存処理のスキル化ラッパ**に留める（大規模改修禁止）。

---

## 8. 受け入れ基準（テスト）

1. **並列 juror**: 2 juror が並列実行され、両 verdict が記録される。
2. **Consensus cheap path**: 一致ケースで judge が**呼ばれない**（judge クライアントが未コール）。
3. **Escalation**: 不一致ケースで judge が呼ばれ `decided_by=judge` になる。
4. **Sampling**: sample_rate>0 で、一致ケースの一部でも judge が後検証として記録される（finalは合議のまま）。
5. **Delta**: 同一記事を2ループ流すと `delta_total` が正しく算出され up/down 分別される。
6. **Bench**: `bench.py` が3構成の表を出力し、合格ライン判定を返す。
7. **Decision log**: 全判定が `decisions/*.jsonl` に追記される（#01と同形式）。

---

## 9. config.yaml（初期値）

```yaml
jurors:
  - local-qwen
  - deepseek-flash
judge:
  model: sonnet            # or pro
consensus:
  total_tolerance: 4       # τ
  require_route_match: true
  sample_rate: 0.05        # キャリブレーション用
bench:
  accuracy_margin: 0.03    # vs sonnet-only
  cost_ratio_max: 0.35
output:
  scored: brain/queue/scored
  decision_log: brain/log/decisions
```

## 10. リスクと緩和

| リスク | 緩和 |
|---|---|
| judge 過剰発火でコスト増 | τ チューニング + bench で judge発火率を常時監視 |
| juror の系統的バイアス | sample_rate の後検証 + delta 監視で逸脱検知 |
| 安価モデルの精度不足 | 合格ライン未達なら τ を絞り judge 比率を上げる（精度/コストのダイヤル） |
| 既存 triage との二重実装 | 現行 triage を council に置換（フラグで切替可能にしA/B） |

---
name: batch-review-default
description: まとめて進めた分を、元の枝との差の全体でレビューする
---
<task>
「{{task.title}}」で複数のサブスレッドの作業を 1 つの枝にまとめた。件ごとのレビューとテストは済んでいる。
**合わせた結果**をレビューする。

依頼:
{{task.description}}
</task>

<rules>
- 見る差は、元の枝（`{{project.defaultBranch}}`）との全体: `git diff {{project.defaultBranch}}...HEAD`。手元に無ければ `origin/{{project.defaultBranch}}` を使う
- 入れた件・とばした件・ぶつかりを直した件は、下の「Results of the steps before this one」にある。とばした件の作業が半分だけ入っていないかも見る
- 件の行の下に「file(s) were not committed when it pushed」があれば、**その入れなかったファイルの中に、必要なソースが無いかを見る**（フォルダーごとの件数になっている分も、書いてある場所で `git status` を見て確かめる）。必要なものは、そのサブスレッドの作業から分かる形でこの枝に入れてコミットし、`summary` に書く。入れられないときは `failed` で報告し、`reason` にファイル名を書く。要らないものは消さない
- 直すのは、**件どうしの食い違い**と、**合わせたことで壊れた所**だけ。ほかの改善・整形・作り直しはしない
- 見つけた問題が大きい、または人の判断が要るとき（仕様の選び直し、件の作業のやり直し、多くのファイルにわたる変更など）は、**直さずに** `failed` で報告し、`reason` に何が問題かを書く
- 直したものはコミットする。コミットしたかどうかに関わらず、`push` はしない

{{project.sidekickPrompt}}
</rules>

<output>
`summary` は、次の順で書く。人はこれを読んで承認する。

1. `このレビューが足したコミット: N 件`（直していなければ 0 件）
2. 足したコミットごとに 1 行: `<短いハッシュ> 何を直したか — なぜ`
3. 差の見方: `git diff <レビューを始める前の HEAD>..HEAD`（足したコミットがあるとき。ハッシュを入れて書く）。画面では、スレッドのアクティビティの「変更ファイル」から元の枝との差を開ける
4. 見たことと、残る注意

レビューを始める前に `git rev-parse --short HEAD` を控えておくこと。
</output>

{{module.reviewPerspectives}}

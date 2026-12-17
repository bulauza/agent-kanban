// 変更の説明ツアー（renderer/diff-tour.js・差分タブ・src/agent.js の diffTour）の文言
(typeof module === 'object' && module.exports ? require('../i18n.js') : I18n).add({
  "説明ツアー": {"en": "Guided tour", "es": "Recorrido guiado", "fr": "Visite guidée", "zh": "讲解导览"},
  "説明ツアーを作る": {"en": "Create guided tour", "es": "Crear recorrido guiado", "fr": "Créer une visite guidée", "zh": "生成讲解导览"},
  "説明ツアーを作っています…": {"en": "Creating guided tour…", "es": "Creando recorrido guiado…", "fr": "Création de la visite guidée…", "zh": "正在生成讲解导览…"},
  "読む順に並べ、ファイルごとの説明を付けて表示します": {"en": "Show the files in reading order, each with a short explanation", "es": "Muestra los archivos en orden de lectura, cada uno con una breve explicación", "fr": "Affiche les fichiers dans l’ordre de lecture, chacun avec une courte explication", "zh": "按阅读顺序显示文件，并附上每个文件的说明"},
  "エージェントに、変更を読む順に並べ直し、ファイルごとに1〜2行の説明を付けてもらいます": {"en": "Ask the agent to reorder the changes into a reading order and add a one- or two-line explanation to each file", "es": "Pide al agente que reordene los cambios en orden de lectura y añada una explicación de una o dos líneas a cada archivo", "fr": "Demande à l’agent de réordonner les changements dans un ordre de lecture et d’ajouter une explication d’une ou deux lignes à chaque fichier", "zh": "让代理把变更按阅读顺序重新排列，并为每个文件写一两行说明"},
  "説明ツアーを作れませんでした: {message}": {"en": "Could not create the guided tour: {message}", "es": "No se pudo crear el recorrido guiado: {message}", "fr": "Impossible de créer la visite guidée : {message}", "zh": "无法生成讲解导览：{message}"},
  "もう一度": {"en": "Try again", "es": "Reintentar", "fr": "Réessayer", "zh": "重试"},
  "ツアーを作ったあとで差分が変わりました。": {"en": "The diff has changed since the tour was created.", "es": "El diff cambió después de crear el recorrido.", "fr": "Le diff a changé depuis la création de la visite.", "zh": "生成导览之后差异已发生变化。"},
  "作り直す": {"en": "Recreate", "es": "Volver a crear", "fr": "Recréer", "zh": "重新生成"},
  "今の差分で、説明ツアーを作り直します": {"en": "Recreate the guided tour from the current diff", "es": "Vuelve a crear el recorrido guiado con el diff actual", "fr": "Recrée la visite guidée à partir du diff actuel", "zh": "根据当前差异重新生成讲解导览"},
  "← 前へ": {"en": "← Previous", "es": "← Anterior", "fr": "← Précédent", "zh": "← 上一个"},
  "次へ →": {"en": "Next →", "es": "Siguiente →", "fr": "Suivant →", "zh": "下一个 →"},
  "このタスクには差分がありません": {"en": "This task has no diff", "es": "Esta tarea no tiene diff", "fr": "Cette tâche n’a pas de diff", "zh": "此任务没有差异"},
  "まだ変更はありません": {"en": "No changes yet", "es": "Aún no hay cambios", "fr": "Aucun changement pour l’instant", "zh": "还没有变更"},
  "{agentShort} の返事から説明ツアーを読み取れませんでした": {"en": "Could not read a guided tour from {agentShort}'s reply", "es": "No se pudo leer un recorrido guiado de la respuesta de {agentShort}", "fr": "Impossible de lire une visite guidée dans la réponse de {agentShort}", "zh": "无法从 {agentShort} 的回复中读取讲解导览"},
  "変更の説明ツアーを作りました（{n} ファイル）。「差分」タブで順に見られます": {"en": "Created a guided tour of the changes ({n} files). Step through it in the Diff tab", "es": "Se creó un recorrido guiado de los cambios ({n} archivos). Recórrelo en la pestaña Diferencias", "fr": "Visite guidée des changements créée ({n} fichiers). Parcourez-la dans l’onglet Diff", "zh": "已生成变更讲解导览（{n} 个文件）。可在“差异”标签页中依次查看"},
});

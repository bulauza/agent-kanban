// 指示の入力の補助（@ / # の補完・貼り付けたログを要点だけにする）の表示文。原文（日本語）がキー
(typeof module === 'object' && module.exports ? require('../i18n.js') : I18n).add({
  "↑↓ で選び、Enter / Tab で入れます（Esc で閉じる）": {"en":"↑↓ to choose, Enter / Tab to insert (Esc to close)","es":"↑↓ para elegir, Enter / Tab para insertar (Esc para cerrar)","fr":"↑↓ pour choisir, Entrée / Tab pour insérer (Échap pour fermer)","zh":"用 ↑↓ 选择，Enter / Tab 插入（Esc 关闭）"},
  "タスク": {"en":"Task","es":"Tarea","fr":"Tâche","zh":"任务"},
  "ファイル名": {"en":"Files","es":"Archivos","fr":"Fichiers","zh":"文件"},
  "関数・クラス": {"en":"Functions and classes","es":"Funciones y clases","fr":"Fonctions et classes","zh":"函数和类"},
  "ブランチ": {"en":"branch","es":"rama","fr":"branche","zh":"分支"},
  "状態": {"en":"status","es":"estado","fr":"état","zh":"状态"},
  "指示": {"en":"instructions","es":"instrucciones","fr":"instructions","zh":"指示"},
  "最後の報告": {"en":"latest report","es":"último informe","fr":"dernier rapport","zh":"最后的报告"},
  "閉じる": {"en":"Close","es":"Cerrar","fr":"Fermer","zh":"关闭"},
  "候補を探しています…": {"en":"Looking for suggestions…","es":"Buscando sugerencias…","fr":"Recherche de suggestions…","zh":"正在查找候选…"},
  "当てはまるファイル・関数がありません": {"en":"No matching files or functions","es":"No hay archivos ni funciones que coincidan","fr":"Aucun fichier ni fonction correspondant","zh":"没有匹配的文件或函数"},
  "当てはまるタスク・Issue がありません": {"en":"No matching tasks or issues","es":"No hay tareas ni issues que coincidan","fr":"Aucune tâche ni issue correspondante","zh":"没有匹配的任务或 Issue"},
  "参照（指示の中の # で指したもの）": {"en":"References (items mentioned with # in the instructions)","es":"Referencias (elementos citados con # en las instrucciones)","fr":"Références (éléments cités avec # dans les instructions)","zh":"引用（指示中用 # 指定的内容）"},
  "（貼り付けたログ {total} 行の要点です。全文は添付の {name} にあります）": {"en":"(Key lines of a pasted log of {total} lines. The full log is in the attached {name})","es":"(Líneas clave de un registro pegado de {total} líneas. El registro completo está en el adjunto {name})","fr":"(Lignes clés d'un journal collé de {total} lignes. Le journal complet est dans la pièce jointe {name})","zh":"（粘贴的 {total} 行日志的要点。完整内容在附件 {name} 中）"},
  "ログ {total} 行を要点の {kept} 行にまとめ、全文を「{name}」で添付しました": {"en":"Folded the {total}-line log into {kept} key lines and attached the full log as \"{name}\"","es":"Se resumió el registro de {total} líneas en {kept} líneas clave y se adjuntó completo como «{name}»","fr":"Le journal de {total} lignes a été réduit à {kept} lignes clés et joint en entier sous « {name} »","zh":"已将 {total} 行日志归纳为 {kept} 行要点，并以“{name}”附上完整内容"},
  "元のまま貼る": {"en":"Paste as is","es":"Pegar tal cual","fr":"Coller tel quel","zh":"按原样粘贴"},
  "指示の欄で @ を打つとファイル名・関数名、# を打つとタスク・Issue を補完する。貼り付けたエラーのログ・スタックトレースは要点だけにして、全文を添付する": {"en":"In instruction boxes, typing @ suggests file and function names and # suggests tasks and issues. Pasted error logs and stack traces are folded to their key lines, with the full text attached","es":"En los campos de instrucciones, @ sugiere nombres de archivos y funciones, y # sugiere tareas e issues. Los registros de errores y trazas de pila pegados se reducen a sus líneas clave y se adjunta el texto completo","fr":"Dans les champs d'instructions, @ propose des noms de fichiers et de fonctions, et # propose des tâches et des issues. Les journaux d'erreurs et piles d'appels collés sont réduits à leurs lignes clés, avec le texte complet en pièce jointe","zh":"在指示输入框中，输入 @ 补全文件名和函数名，输入 # 补全任务和 Issue。粘贴的错误日志和堆栈跟踪会只保留要点，并附上完整内容"}
});

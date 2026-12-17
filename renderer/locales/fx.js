// 演出（お祝い・効果音）の設定の表示文。原文（日本語）がキー。「完了」「マージ」「エラー」はほかの辞書にある
(typeof module === 'object' && module.exports ? require('../i18n.js') : I18n).add({
  "演出の強さ": {"en":"Effects","es":"Efectos","fr":"Effets","zh":"特效强度"},
  "にぎやか（紙吹雪）": {"en":"Lively (confetti)","es":"Animado (confeti)","fr":"Festif (confettis)","zh":"热闹（彩纸）"},
  "控えめ（小さな光や弾み）": {"en":"Subtle (small glow and bounce)","es":"Discreto (pequeño brillo y rebote)","fr":"Discret (petite lueur et rebond)","zh":"低调（小光效和弹跳）"},
  "オフ": {"en":"Off","es":"Desactivado","fr":"Désactivé","zh":"关闭"},
  "タスクの完了やマージなどの節目に出すお祝いの演出です。OS で「視差効果を減らす」（動きを減らす）を選んでいると、ここの設定にかかわらずオフになります。": {"en":"Celebration effects shown at milestones such as completing or merging a task. If \"Reduce motion\" is turned on in your OS, effects are off regardless of this setting.","es":"Efectos de celebración que se muestran en hitos como completar o fusionar una tarea. Si «Reducir movimiento» está activado en el sistema operativo, los efectos se desactivan sin importar este ajuste.","fr":"Effets de célébration affichés aux étapes clés, comme terminer ou fusionner une tâche. Si « Réduire les animations » est activé dans le système, les effets sont désactivés quel que soit ce réglage.","zh":"在完成或合并任务等节点显示的庆祝特效。如果在操作系统中开启了“减弱动态效果”，无论此处如何设置都会关闭。"},
  "効果音を鳴らす（外部の音声ファイルは使わず、その場で合成します）": {"en":"Play sound effects (synthesized on the fly, no external audio files)","es":"Reproducir efectos de sonido (se sintetizan al momento, sin archivos de audio externos)","fr":"Jouer des effets sonores (synthétisés à la volée, sans fichiers audio externes)","zh":"播放音效（即时合成，不使用外部音频文件）"},
  "試す": {"en":"Try","es":"Probar","fr":"Essayer","zh":"试一试"},
  "レビュー通過": {"en":"Review passed","es":"Revisión aprobada","fr":"Revue validée","zh":"审查通过"},
  "実績": {"en":"Achievement","es":"Logro","fr":"Succès","zh":"成就"},
  "クリック": {"en":"Click","es":"Clic","fr":"Clic","zh":"点击"},
  "保存する前の選択で、演出と音を試せます。": {"en":"Try the effects and sounds with the current choices, before saving.","es":"Prueba los efectos y sonidos con la selección actual, antes de guardar.","fr":"Essayez les effets et les sons avec les choix actuels, avant d'enregistrer.","zh":"可以在保存前，用当前的选择试一试特效和声音。"},
  "演出の強さがオフなので、演出は出しません。": {"en":"Effects are off, so nothing is shown.","es":"Los efectos están desactivados, así que no se muestra nada.","fr":"Les effets sont désactivés, rien n'est affiché.","zh":"特效强度为关闭，因此不显示特效。"},
  "OS で動きを減らす設定になっているので、演出は出しません。": {"en":"Reduce motion is turned on in your OS, so no effects are shown.","es":"«Reducir movimiento» está activado en el sistema operativo, así que no se muestran efectos.","fr":"« Réduire les animations » est activé dans le système, aucun effet n'est affiché.","zh":"操作系统开启了减弱动态效果，因此不显示特效。"},
  "効果音がオフなので鳴りません。「効果音を鳴らす」にチェックを付けると試せます。": {"en":"Sound effects are off, so nothing plays. Check \"Play sound effects\" to try them.","es":"Los efectos de sonido están desactivados, así que no suena nada. Marca «Reproducir efectos de sonido» para probarlos.","fr":"Les effets sonores sont désactivés, rien n'est joué. Cochez « Jouer des effets sonores » pour les essayer.","zh":"音效已关闭，因此不会发声。勾选“播放音效”即可试听。"},
  "マージしました！": {"en":"Merged!","es":"¡Fusionado!","fr":"Fusionné !","zh":"已合并！"},
  "{n} 件をマージしました！": {"en":"Merged {n} tasks!","es":"¡{n} tareas fusionadas!","fr":"{n} tâches fusionnées !","zh":"已合并 {n} 个任务！"},
  "レビューを通過しました！": {"en":"Review passed!","es":"¡Revisión aprobada!","fr":"Revue validée !","zh":"审查已通过！"},
  "{n} 件のレビューを通過しました！": {"en":"{n} reviews passed!","es":"¡{n} revisiones aprobadas!","fr":"{n} revues validées !","zh":"{n} 个审查已通过！"}
});

// Fecha a janela do Thunderbird pelo mesmo caminho do botao X do KWin,
// para validar se o evento chega no hook do thunderbird.cfg.
var list = (typeof workspace.windowList === "function")
  ? workspace.windowList()
  : workspace.clientList();

for (var i = 0; i < list.length; i++) {
  var w = list[i];
  var cls = "" + (w.resourceClass || "");
  if (cls.toLowerCase().indexOf("thunderbird") !== -1) {
    print("kwin-close-test: fechando " + cls + " / " + w.caption);
    w.closeWindow();
  }
}

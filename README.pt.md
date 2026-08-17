# Fechar-para-bandeja no Thunderbird (Linux / KDE Plasma / Wayland)

Implementado em 17/08/2026 em Fedora 44, KDE Plasma 6.7.4, sessão Wayland,
Thunderbird 153.0.2 (RPM do Fedora).

Faz o botão **X** da janela principal esconder o Thunderbird na bandeja em vez
de encerrar o programa, e devolve a janela com um clique no ícone da bandeja.

---

## Por que precisou de gambiarra

O Thunderbird 153 **tem** ícone de bandeja no Linux: existe uma crate Rust
vendorizada em `rust/sys_tray/` que implementa o StatusNotifierItem do KDE via
`ksni`. Mas ela é quase decorativa. Em `rust/sys_tray/src/linux/system_tray.rs`:

```rust
impl ksni::Tray for SystemTray {
    fn id(&self) -> String { ... }
    fn title(&self) -> String { ... }
    fn status(&self) -> ksni::Status { ... }
    fn icon_name(&self) -> String { ... }
    fn menu(&self) -> Vec<ksni::MenuItem<Self>> { ... }
}
```

Não há `activate()`, então **clicar no ícone nativo não faz nada**. E em
`rust/sys_tray/src/linux/mod.rs` o menu inteiro é um único item:

```rust
let menus = [TrayItem::ActionItem {
    label: quit_msg.into(),
    action: Action::Quit,
    ...
}];
```

Além disso `update_unread_count` é um no-op declarado ("unimplemented as yet"),
e o título é a string chumbada `"Thunderbird Daily"` — o que explica esse rótulo
aparecer no barramento mesmo em build estável.

Ou seja: não existe nenhuma máquina de esconder/restaurar janela para engatar.
As prefs relevantes:

| Pref | Situação no Linux |
|---|---|
| `mail.biff.show_tray_icon_always` | funciona, mas default `false` fora do canal Nightly |
| `mail.biff.show_tray_icon` | idem; o checkbox da UI é `#ifdef XP_WIN` |
| `mail.minimizeToTray` | existe no binário, **sem implementação no Linux** |
| `mail.closeToTray` | `#ifdef XP_WIN` até no comm-central tip (Daily) |

Patchear o Rust exigiria recompilar `libxul.so` — horas de build e dezenas de GB.
Então a interceptação do fechar é feita por JS privilegiado (AutoConfig), e o
ícone funcional é um helper externo.

---

## Arquitetura

```
    clique no X                          clique no ícone da bandeja
         │                                          │
         ▼                                          ▼
  thunderbird.cfg                              tb-tray (Python)
  (JS privilegiado                             publica StatusNotifierItem
   dentro do TB)                               próprio; Activate escreve
         │                                     arquivo-gatilho no perfil
         │ cancela o evento                              │
         │ nsIBaseWindow.visibility = false              │
         │                                               │
         └──────── nsITimer 600ms lê os gatilhos ◄────────┘
```

O canal de comunicação é arquivo no diretório do perfil, escolhido por ser
síncrono, sem dependência e trivial de depurar. O custo é um timer de 600 ms.

### Arquivos

| Caminho | Dono | Função |
|---|---|---|
| `~/thunderbird-close-to-tray/thunderbird.cfg` | fonte | original versionado |
| `~/thunderbird-close-to-tray/autoconfig-closetotray.js` | fonte | original versionado |
| `/usr/lib64/thunderbird/thunderbird.cfg` | root | cópia ativa; intercepta o close |
| `/usr/lib64/thunderbird/defaults/pref/autoconfig-closetotray.js` | root | liga o AutoConfig |
| `~/.local/bin/tb-tray` | usuário | ícone de bandeja funcional |
| `~/.config/autostart/tb-tray.desktop` | usuário | sobe o helper no login |
| `~/thunderbird-close-to-tray/kwin-close-test.js` | usuário | script de teste do KWin |

Os dois arquivos em `/usr/lib64` **não pertencem ao RPM**, então sobrevivem a
`dnf update` (o rpm não remove arquivos que não são dele).

### Prefs do AutoConfig

```js
pref("general.config.filename", "thunderbird.cfg");
pref("general.config.obscure_value", 0);      // texto puro, sem o ROT13 histórico
pref("general.config.sandbox_enabled", false); // privilégios completos no .cfg
```

### Prefs no perfil

```js
user_pref("mail.biff.show_tray_icon", true);
user_pref("mail.biff.show_tray_icon_always", false);  // ícone nativo inerte desligado
user_pref("mail.minimizeToTray", true);               // no-op no Linux, inofensivo
```

O nativo fica desligado para não haver dois ícones. O `tb-tray` substitui ele.

---

## Como usar

- **X na janela** → esconde na bandeja, processo continua rodando
- **Clique esquerdo no ícone** → alterna esconder/mostrar; se o TB estiver
  fora, inicia ele
- **Clique do meio no ícone** → encerra o Thunderbird de verdade
- **Ctrl+Q ou File → Quit** → encerra normalmente (o hook detecta a saída
  legítima via `quit-application-requested` e deixa o close passar)

### Gatilhos manuais

Escritos no diretório do perfil:

```bash
PROFILE=$(ls -d ~/.thunderbird/*.default-release | head -1)
touch "$PROFILE/closetotray.hide"
touch "$PROFILE/closetotray.show"
touch "$PROFILE/closetotray.toggle"
touch "$PROFILE/closetotray.quit"
```

---

## Verificação

O `.cfg` registra tudo em `/tmp/tb-closetotray.log`:

```
[16:09:04] autoconfig carregado
[16:09:04] polling iniciado (600ms) em <caminho do perfil>
[16:09:05] hook de close instalado
[16:10:17] close: interceptado, escondendo em vez de encerrar
[16:10:17] hide: janela escondida (hiddenCount=1)
[16:10:40] show: janela restaurada
```

Ver o item registrado na bandeja:

```bash
busctl --user get-property org.kde.StatusNotifierWatcher /StatusNotifierWatcher org.kde.StatusNotifierWatcher RegisteredStatusNotifierItems
```

Testar o fechamento pelo mesmo caminho do botão X, sem clicar:

```bash
busctl --user call org.kde.KWin /Scripting org.kde.kwin.Scripting loadScript ss ./kwin-close-test.js tbclosetest
busctl --user call org.kde.KWin /Scripting org.kde.kwin.Scripting start
busctl --user call org.kde.KWin /Scripting org.kde.kwin.Scripting unloadScript s tbclosetest
```

---

## Limitações conhecidas

1. **Foco ao restaurar.** No Wayland, `visibility = false` destrói a superfície
   da janela e `true` cria outra. O `win.focus()` pode não elevar a janela nem
   dar foco, porque o Wayland restringe roubo de foco. Se a janela voltar atrás
   das outras, o ajuste é usar token de ativação do `xdg-activation`.
2. **Sem menu de contexto.** O helper anuncia `Menu = /NO_DBUSMENU`; a v1 não
   implementa `com.canonical.dbusmenu` (marshalling recursivo `(ia{sv}av)`).
   Por isso "encerrar" ficou no clique do meio.
3. **Não inicia escondido.** No login o Thunderbird abre a janela normalmente.
   Não há equivalente ao `-startintray` do Telegram; daria para implementar
   escondendo em `final-ui-startup` sob uma pref própria, ao custo de um
   possível flash da janela.
4. **Sem contador de não lidas.** O `update_unread_count` do Thunderbird é
   no-op no Linux, e o helper não tem acesso a essa informação.
5. **Upgrade de série do Thunderbird.** O mecanismo depende de `nsIBaseWindow`,
   `nsIAppStartup` e do evento `close` cancelável — APIs internas e estáveis há
   muitos anos, mas sem contrato. Se um upgrade quebrar, o log dirá onde.
6. **Uma janela.** O hook age na 3pane mais recente (`mail:3pane`). Janelas de
   composição e outras seguem fechando normalmente, que é o comportamento certo.

---

## Como desfazer

```bash
# 1. helper
pkill -f tb-tray
rm ~/.local/bin/tb-tray ~/.config/autostart/tb-tray.desktop

# 2. autoconfig (precisa de root)
pkexec /bin/sh -c 'rm -f /usr/lib64/thunderbird/thunderbird.cfg /usr/lib64/thunderbird/defaults/pref/autoconfig-closetotray.js'

# 3. devolver o ícone nativo, se quiser (com o TB fechado)
#    editar ~/.thunderbird/<perfil>/prefs.js:
#    user_pref("mail.biff.show_tray_icon_always", true);
```

Depois disso o Thunderbird volta ao comportamento de fábrica: fechar encerra.

---

## Referências

- `rust/sys_tray/src/linux/mod.rs` e `system_tray.rs` no comm-central
  (`https://hg.mozilla.org/comm-central/raw-file/tip/rust/sys_tray/...`)
- `mail/app/profile/all-thunderbird.js` — `mail.closeToTray` sob `#ifdef XP_WIN`
- `mailnews/mailnews.js` — default de `show_tray_icon_always` sob `#ifdef NIGHTLY_BUILD`
- `applets/systemtray/statusnotifieritemsource.cpp` do plasma-workspace — o
  Plasma aceita caminho absoluto em `IconName` e o entrega ao `KIconLoader`

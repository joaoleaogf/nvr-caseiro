# camera-nvr · painel remoto (Vercel)

Site estático (HTML, CSS e módulos JS — sem build, sem framework). É **a** tela do
NVR, servida de dois lugares com o mesmo código:

- pela **Vercel** (`cameras.exemplo.com.br`), com o hub e o login do Google, falando com
  o PC de casa pelo Cloudflare Tunnel;
- pelo **próprio gravador** (`http://IP-DO-PC:8080`), em casa, sem internet — o
  servidor marca a página (`<html data-local="1">`) e ela usa a API da mesma origem.
  Só os arquivos de tela saem de lá (lista fixa no `server.js`); `api/` e `scripts/`
  são do hub e nunca são servidos pelo gravador.

Ao vivo, gravações e alertas para todos; **Ajustes** (`ajustes.js`, carregado só quando
o dono abre a aba) para configurar. O hls.js vem de `vendor/`, não de CDN, para as
gravações tocarem em casa sem internet.

```
vercel deploy --prod      # dentro de painel/
```

O endereço da API vem de `?api=https://...` (guardado no `localStorage`) e, sem isso,
cai no padrão `https://nvr.exemplo.com.br`. O `nvr.config.json` do PC precisa ter a
origem da Vercel em `allowedOrigins` — senão o CORS e os WebSockets são recusados.

## A tela

O vídeo ocupa a tela toda e todo o resto flutua por cima, em vidro cinza. No ao vivo
o HUD **se apaga sozinho** depois de 6 s sem ninguém mexer (volta a qualquer toque);
um toque no vídeo esconde/mostra na hora, dois toques entram em tela cheia de verdade.
O botão de enquadramento alterna entre caber inteiro e preencher — o padrão é caber,
porque preencher corta as bordas da imagem, que numa câmera é justamente onde
aparecem as coisas.

## A linha do tempo das gravações

A barra de baixo é uma **tira de quadros**: cada célula é uma miniatura de verdade
daquele instante da gravação, vinda de
`GET /api/recordings/:id/thumb/:arquivo/:segundos` (o servidor extrai com ffmpeg e
guarda em disco; ver [web/README.md](../web/README.md)).

O eixo é **hora do dia**, não o arquivo: cada célula é um instante da grade (1 h,
30, 10, 5, 1 min ou 15 s, pelo zoom) e o servidor diz onde cada arquivo começa
(`startMs`) e quanto dura (`durationMs`). Onde não há gravação, a célula aparece
riscada — assim um buraco de câmera fora do ar fica visível em vez de a régua
"encolher" o tempo. Por isso o cursor nunca sai do lugar certo mesmo com arquivos
curtos, que é o que sobra quando a câmera cai no meio do segmento.

Arrastar (ou roda / setas / pinça) move a tira sob o cursor fixo do meio. Enquanto
arrasta, a própria miniatura sob o cursor vira a prévia em tela cheia — é por isso
que dá para "passar o filme" rápido: nada disso pede vídeo ao PC. Só quando a mão
para, 400 ms depois, o painel pede a conversão daquele ponto; se o instante escolhido
já está no vídeo carregado, ele apenas pula (`currentTime`) e não abre outra
conversão. Com o vídeo tocando, o cursor anda junto.

Duas filas evitam derrubar o PC: no navegador, 4 miniaturas por vez, sempre a mais
próxima do cursor primeiro (as células que saem da tela desistem do pedido); no
servidor, 4 `ffmpeg` por vez (uma miniatura leva ~120 ms) e `503` quando a fila enche.

## O que o painel evita pedir

Cada foto do trilho de câmeras acorda o RTSP da câmera no PC e gasta dados do
celular, e o `/api/state` faz o servidor olhar o disco. Então: as fotos param
enquanto o HUD está escondido (ninguém olhando) ou a aba em segundo plano, e voltam
no mesmo instante em que você mexe; o `/api/state` também para com a aba oculta.

## Alertas e avisos no celular

A terceira aba, **Alertas**, é o lado de fora do sistema de detecção que roda no
PC (como ele funciona está em [web/README.md](../web/README.md)). Ela tem três
pedaços:

- **Em casa agora** — os moradores, aceso quem está. Vem da varredura de Wi-Fi do
  servidor, não das câmeras. Morador se cadastra em **Ajustes → Moradores**; o botão
  “É este aparelho” só funciona com o celular no Wi-Fi de casa, falando direto com o
  PC (`http://IP-DO-PC:8080`).
- **Avisos neste aparelho** — liga/desliga o Web Push deste celular.
- **Últimos alertas** — o feed, com a foto do momento e a pessoa já circulada.
  As fotos vêm pelo token de mídia no caminho da URL, porque um `<img>` de outra
  origem não manda o cookie da sessão.

### Alertas × Tudo

O feed tem dois modos, e é o que separa *me avisa* de *deixa eu conferir*:

- **Alertas** — só o que passou na triagem do gravador. É esta lista que tem o
  número vermelho e que corresponde ao que tocou o celular.
- **Tudo** — a auditoria: cada quadro que virou registro, inclusive o que ficou de
  fora, com o motivo embaixo do título (“confiança de 56% — o mínimo é 70%”). O
  número ao lado do botão é quanto a triagem cortou nas últimas 24 h; sem ele
  ninguém descobriria que há o que conferir.

Três cuidados que valem lembrar ao mexer nesta parte:

- Na auditoria o painel **não marca nada como lido**: quem foi só conferir o que
  ficou de fora não pode zerar o número vermelho de quem ainda não viu os alertas.
- A **regra da triagem entra na chave da sessão**, senão oito cortes seguidos por
  “confiança baixa” se juntariam com o alerta de verdade que aconteceu no meio.
- No cartão de sessão o motivo aparece **pela regra** (“confiança baixa”), não pelo
  número de um dos itens — cada número aparece ao abrir a lista.

### Instalar como app

**Android** é o caso fácil: o Chrome dispara `beforeinstallprompt`, o painel guarda
o evento e mostra um botão **“Instalar app”** de verdade, em vez de mandar você
caçar no menu ⋮. Instalar dá ícone próprio e janela sem barra de endereço — mas os
avisos funcionam **mesmo sem instalar**, porque o Android não exige isso.

**iPhone** é o caso chato: o Safari não deixa um site comum pedir notificação. Web
Push só funciona depois de *Compartilhar › Adicionar à Tela de Início*, abrindo o
painel por esse ícone, e o Safari não oferece botão de instalar — a dica no painel
explica o caminho.

Os ícones cobrem os dois: `icon-192.png` e `icon-512.png` para o Android,
`icon-maskable-512.png` com o desenho reduzido a 62% (o Android recorta em
círculo, e o que passa da zona segura some) e `icon-180.png` para o
`apple-touch-icon` do iOS, que só aceita PNG.

O service worker **não guarda nada em cache** de propósito: painel de câmera que
mostra estado velho engana mais do que ajuda. Ele existe só para receber os avisos
com o app fechado.

Um detalhe que custou pensar: a foto do alerta mora no servidor de casa (outra
origem), e o aviso chega quando ninguém tem o app aberto para perguntar o
endereço da API. Então a página deixa esse endereço guardado no **Cache Storage**
(`nvr-config` → `/api-base`), que o worker lê na hora de montar a notificação.

Cada tipo+câmera tem sua **tag**: um alerta novo da mesma câmera substitui o
anterior, em vez de empilhar cinco avisos iguais na tela de bloqueio.

## Detalhes que vão ao ar junto

- `vercel.json` traz o **CSP**: o `img-src`/`media-src`/`connect-src` precisa citar o
  domínio do túnel, senão as miniaturas e o vídeo não carregam.
- O `<video>` ao vivo usa MSE por WebSocket; iPhone antigo (sem MSE) cai no HLS. A
  mídia (HLS, foto, miniatura) vai por um token curto no caminho da URL, porque o
  player nativo do iPhone não manda o cookie da sessão.
- Falar pela câmera exige HTTPS e permissão de microfone — daí o
  `Permissions-Policy: microphone=(self)`.

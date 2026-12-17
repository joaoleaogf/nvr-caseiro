# camera-nvr · painel web

Controlador via navegador para o NVR: **iniciar/parar gravação**, configurar
**retenção** e **pasta destino**, gerenciar câmeras e **ver ao vivo**. É também o
novo *motor* de gravação — substitui os scripts `.cmd` (o próprio servidor Node
grava, reinicia câmeras que caem e aplica a retenção).

**Node.js puro, zero dependências npm** (só precisa do `ffmpeg`). Roda no
**Windows**, porque o WSL normalmente não enxerga a LAN das câmeras.

## Como rodar

```powershell
cd C:\CameraGravacoes\web
copy nvr.config.example.json nvr.config.json   # edite IP/usuário/senha das câmeras
node server.js
```

Abra **http://localhost:8080**.

`nvr.config.json` contém as senhas → está no `.gitignore`, nunca vai para o git.

## Iniciar junto com o Windows

```powershell
# modo usuário (não precisa admin) — roda enquanto você está logado
powershell -ExecutionPolicy Bypass -File .\install-web.ps1

# 24/7 de verdade (antes do login) — PowerShell como Administrador
powershell -ExecutionPolicy Bypass -File .\install-web.ps1 -System
```

O `install-web.ps1` **remove as tarefas antigas** (`CameraRecorder`/`CameraCleanup`)
e registra a tarefa única **`CameraNVR`**, que sobe o servidor (que grava, limpa e
serve o painel).

## A tela

É **uma só**, a mesma nas duas portas: o gravador serve a pasta [`painel/`](../painel)
em `http://IP-DO-PC:8080` (em casa, sem internet e sem hub), e a Vercel serve a mesma
pasta em `cameras.exemplo.com.br` (de fora, com login do Google). Servida pelo gravador,
a página vem marcada como local e fala com a API da mesma origem.

| Aba | Para quê | Quem vê |
|---|---|---|
| **Ao vivo** | uma câmera em tela cheia, ou **todas** (botão de grade, até 4); mover, luz, falar | todos |
| **Gravações** | linha do tempo arrastável, 1–8×, baixar arquivo | dono e morador |
| **Alertas** | quem está em casa, saúde das câmeras, alertas agrupados por sessão, clipe para compartilhar | dono e morador |
| **Ajustes** | câmeras (assistente, zonas), moradores, avisos, IA, gravação, detecção, acesso, registro | só o dono |

Os números de manutenção (disco, arquivos, retenção) moram em **Ajustes → Gravação**;
na tela de uso só aparecem quando há problema (disco perto do mínimo, câmera sem sinal).

### Link direto (monitor de parede)

```
http://IP-DO-PC:8080/#mosaico
```

Abre o ao vivo com todas as câmeras lado a lado (SD). `#gravacoes`, `#alertas` e
`#ajustes` abrem as outras abas.

## Adicionar câmera sem saber o IP

**+ Adicionar câmera** abre um assistente que acha as câmeras da rede sozinho.
Três fontes, porque nenhuma sozinha pega tudo:

| fonte | como | o que achou nesta casa |
|---|---|---|
| **DVRIP** | broadcast na porta 34569 (é como o app iCSee acha as câmeras) | as duas Xiongmai, com IP, MAC, número de série e nome |
| **ONVIF** | WS-Discovery em multicast | ninguém — a Yoosee não responde |
| **portas** | os aparelhos da tabela ARP testados na 554, 34567, 5000, 8899 | as três, inclusive a Yoosee |

O modelo sai das portas: 34567 aberta é Xiongmai; 5000/8899 sem 34567 é o perfil
Yoosee. Medido: **3 câmeras entre 21 aparelhos da rede em ~3,5 s**, 8 de 8 buscas
completas.

Dois detalhes que custaram medição:

- **Wi-Fi de câmera tem picos de ~1 s.** A porta responde em poucos ms, mas uma
  tentativa única de 700 ms perdia a Yoosee numa busca sim, noutra não. Agora há
  uma segunda tentativa, só em timeout (porta recusada responde na hora).
- **Portas em paralelo, e junto com o broadcast.** Testadas uma a uma, um celular
  que ignora a 554 custava 4 portas × todas as tentativas, e a busca levava 22 s.

**Testar** faz uma tentativa só por clique: na Xiongmai, o login DVRIP diz na hora
se a senha está errada (`Ret=203`); depois um quadro do RTSP prova que o NVR vai
conseguir gravar, e volta como foto para o assistente. Várias senhas erradas
seguidas bloqueiam o usuário em alguns firmwares — por isso nada de tentar sozinho.

### A câmera que muda de IP

Toda varredura de presença (de minuto em minuto) já lê a tabela ARP. O servidor
aproveita: câmera sem MAC cadastrado **aprende** o MAC do IP dela, e câmera cujo MAC
aparece em **outro** IP (o roteador trocou depois de uma queda de luz) é atualizada
e religada — só ela, as outras seguem gravando. Nenhum pacote extra na rede.

## Modelos de câmera

No cadastro da câmera, **Modelo** define a URL RTSP e o transporte:

| Modelo | Usuário / senha | URL (HD · SD) | Transporte |
|---|---|---|---|
| Xiongmai / iCSee (padrão) | senha do dispositivo no iCSee | `.../user=U_password=S_channel=1_stream=0.sdp?real_stream` · `stream=1` | TCP |
| Yoosee | `admin` + senha do **NVR** ativado no app | `rtsp://admin:S@IP:554/onvif1` · `/onvif2` | UDP (TCP não funciona) |

### Controles por modelo

| | Mover (PTZ) | Luz branca | Volume | Falar | Reiniciar |
|---|---|---|---|---|---|
| Xiongmai (DVRIP, porta 34567) | ✅ | ✅ | ✅ | ✅ | ✅ |
| Yoosee (ONVIF) | ✅ | — | — | — | ✅ |

A Yoosee não fala DVRIP; o movimento vai por **ONVIF**, o mesmo modo “NVR/ONVIF”
do app que libera o RTSP. A porta do serviço varia por firmware, então o servidor
procura sozinho (5000, 8899, 80, 8080, 2020, 8000) e guarda o que achou. Se a
câmera estiver fora do ar ou com o modo ONVIF desligado, o painel diz qual dos dois é.

### D-pad invertido

Várias câmeras respondem ao contrário do desenho (↑ desce, ← vai para a direita),
seja por firmware ou por estarem montadas de cabeça para baixo. Cada câmera tem
**Inverter esquerda/direita** e **Inverter cima/baixo** no cadastro (`invertPan` e
`invertTilt` no `nvr.config.json`). O padrão vem do modelo — as **Xiongmai já vêm
invertidas**, as Yoosee não —; se a sua se comportar diferente, é só desmarcar.

## Alertas: pessoa detectada e quem está em casa

Uma escada de três degraus, do barato para o caro. A ordem existe por CPU: o
degrau de cima custa zero e o de baixo só roda nos poucos quadros em que
aconteceu alguma coisa.

| degrau | quem faz | custo | o que entrega |
|---|---|---|---|
| **gatilho** | um quadro da sub-stream a cada `detectIntervalSec` (padrão 3 s) | ~1,5% de um núcleo por câmera | “olha isto” |
| **confirmação** | YOLO (ONNX) no PC | ~300 ms por quadro | “são 2 pessoas, 87%, nestas posições” |
| **zona** | o servidor | ~0 | “e elas estão *no portão*, não na rua” |

Sem o segundo degrau, cada galho balançando viraria alerta. Sem o terceiro, o
vizinho passando na calçada acordaria a casa toda.

### Ligar a detecção

1. Instale o detector (é a **única** dependência npm do projeto, e é opcional —
   sem ela o NVR sobe igual e a detecção cai para “o que a câmera disser”):
   ```powershell
   cd C:\CameraGravacoes\web
   npm install
   ```
2. Baixe um modelo YOLO em ONNX para `C:\CameraGravacoes\bin\yolo11n.onnx`
   (~11 MB, [assets do Ultralytics](https://github.com/ultralytics/assets/releases)).
   O caminho é ajustável em **Detecção** no painel.
3. O painel mostra em **Detecção** se o modelo carregou e, por câmera, se o
   alarme está chegando.

Roda em **CPU de propósito**: o detector só acorda quando alguma coisa aconteceu,
uns poucos quadros por minuto, não a 30 fps. Não vale a briga de instalar o build
CUDA para economizar 200 ms num evento a cada dez minutos.

### Por que o gatilho olha os quadros, e não o alarme da câmera

O plano original era usar o alarme que as Xiongmai empurram pela porta 34567:
custo zero. Medido em 18/09/2026, **não funciona nestas câmeras**: com a detecção
humanoide ligada no firmware, escutei tudo que as duas câmeras do portão mandaram
por 4 minutos — nenhuma mensagem, de código nenhum — enquanto o YOLO rodando na
gravação do mesmo intervalo achava gente passando. Um gatilho que falha calado é
pior que um que custa um pouco de CPU.

Então o modo `auto` (e o `motion`) amostra um quadro a cada `detectIntervalSec` e
manda direto ao YOLO. Custo medido: decodificar a sub-stream 800×448 HEVC sai a
~70× o tempo real numa thread (~1,5% de um núcleo por câmera); o YOLO leva ~0,3 s
por quadro. Três câmeras a cada 3 s ≈ 30% de **um** núcleo.

O limite é a amostragem: comparado segundo a segundo com a gravação, em 5 minutos
passaram 5 pessoas, quase todas visíveis só 1–2 s (gente atravessando a rua ao
fundo), e o intervalo de 3 s pegou 2. Quem **entra** pelo portão fica visível
muito mais tempo. Para pegar também quem passa correndo, baixe o intervalo — o
custo cresce na mesma proporção.

O modo `alarm` continua existindo para firmware que empurre alarme de verdade.

### O alarme da câmera

As Xiongmai empurram alarme sozinhas pela porta 34567 (DVRIP): `MotionDetect`,
e nos firmwares que têm, `HumanDetection` e `PEA`/tripwire. O servidor mantém uma
conexão por câmera só para isso, separada da dos controles, e reconecta sozinho
com espera crescente.

No cadastro da câmera, **“O que esta câmera detecta?”** pergunta ao firmware o que
ele sabe fazer e diz se está ligado. Se a detecção humanoide existir mas estiver
desligada, ligue no app **iCSee** — o painel não mexe na configuração da câmera de
propósito (escrever no bloco `Detect` de um firmware desconhecido é jeito fácil de
perder a câmera).

Câmera sem alarme (a Yoosee) cai no **modo vídeo**: um ffmpeg analisa 2 quadros
por segundo da sub-stream e avisa quando a diferença entre quadros passa do
`motionThreshold`. Funciona, mas gasta CPU o tempo todo e erra mais de madrugada,
quando o ruído do sensor sobe — por isso é a segunda opção, não a primeira.

Alarme de **sabotagem** (`VideoBlind`, `VideoLoss`) vira um evento próprio: câmera
tapada ou sem sinal é justamente o que se quer saber na hora.

O modo vídeo abre **mais uma conexão RTSP** na câmera, além da gravação. As
Xiongmai aguentam de sobra; numa câmera Wi-Fi barata que já vive caindo, se a
gravação começar a falhar depois de ligar a detecção, é o primeiro suspeito —
ponha aquela câmera em **Detecção: desligada** e veja se estabiliza.

### Como saber se está funcionando

Cada card de câmera tem uma linha de estado da detecção, do tipo:

```
🟢 olhando o vídeo · um quadro a cada 3s · última pessoa vista 12s atrás · 1 zona
🟢 olhando o vídeo · um quadro a cada 3s · nenhuma pessoa vista ainda · zona muito pequena (Portão) · 🔕 só registra
```

Ela responde de uma olhada as perguntas de "liguei os alertas e não chega nada":
o detector está recebendo quadros? já viu alguém? a zona é plausível? esta câmera
avisa ou só registra? Passe na frente da câmera: se "última pessoa vista" mudou e o
alerta não saiu, o problema é a zona.

### Registrar ≠ avisar

Cada câmera tem **“Avisar no celular”** no cadastro. Desmarcado, ela continua
gerando evento (aparece no feed, fica na linha do tempo, guarda a foto) mas não
toca o celular de ninguém.

Isso existe por causa das **câmeras internas**. Numa cozinha, a pessoa entra e sai
do quadro o dia todo: eventos separados por mais de 45 s são eventos novos, e cada
um seria uma notificação. No portão isso é exatamente o que se quer; na cozinha,
vira spam em dois dias e você desliga tudo. O padrão é avisar — desmarque nas
internas.

### Triagem: o que vira alerta

Uma câmera de portão apontada para a rua registra o dia inteiro: gente passando na
calçada, o vizinho lavando o carro, um poste que o modelo achou que era pessoa com
56% de certeza. Tudo isso **é gravado** — mas nada disso precisa acordar ninguém.

A triagem é o filtro entre *detectar* e *alertar*. Quem passa vai para a aba
**Alertas**, conta no número vermelho e toca o celular; quem não passa fica no
registro e aparece em **Alertas → Tudo**, com o motivo escrito ao lado. Nada é
apagado: a auditoria é a lista inteira, e é dela que se descobre qual número mexer.

As regras ficam em **Ajustes → Detecção → Triagem** e valem para alerta de pessoa
(câmera cega, sem sinal e disco cheio passam sempre — são poucos e cada um importa):

| Regra | Corta | Padrão |
| --- | --- | --- |
| **Confiança mínima** | “pessoa” com 56% de certeza — metade das vezes é um poste | 75% |
| **Tamanho mínimo** | quem ocupa pouca altura do quadro: está na rua, não no portão | 12% |
| **Tempo mínimo** | quem passa reto. Segura o aviso por esses segundos, então vem desligado | 0 s |
| **Máximo por câmera por hora** | a enxurrada: passado o teto, o resto da hora vai só para a auditoria | 12 |

Confiança aqui **não** é a mesma de *Detecção*: aquela (`detectMinScore`, 45%)
decide o que o YOLO conta como pessoa e portanto o que vira **registro**; esta
decide o que, dentre o que foi registrado, vira **alerta**.

Quem foi barrado por “passou reto” ou por um quadro ruim pode ser **promovido**: o
evento aberto cresce enquanto a pessoa continua no quadro, a triagem é refeita a
cada atualização e, no momento em que passa, o alerta sobe e o celular toca. O
contrário nunca acontece — um alerta que já tocou não volta para a auditoria.

O teto por hora é contado em memória: reiniciar o servidor zera a conta da hora.

### Veículos e animais

O mesmo modelo que acha pessoas também conhece carro, moto, ônibus, caminhão, cachorro e
gato. Em **Ajustes → Detecção** dá para ligar os dois grupos; é a mesma passada do modelo,
então não gasta processador a mais.

Eles só viram registro quando **chegam**: o carro que já estava estacionado na frente do
portão não repete a cada 3 segundos (`lib/parados.js`). Um objeto volta a ser novidade
depois de sumir por 30 minutos. Com zonas desenhadas, o que está fora delas não conta, como
acontece com as pessoas.

Por padrão, veículo e animal aparecem no painel e não tocam o celular. Para avisar, crie
uma regra.

### Regras da casa: para onde vai cada alerta

A triagem responde "essa detecção presta?". As regras respondem "quem precisa saber?".
Ficam em **Ajustes → Avisos → Regras da casa** (`lib/regras.js`), e cada uma combina:

- **o que**: pessoa, veículo, animal, alguém chegou ou saiu, câmera sem imagem ou sem
  sinal, portão aberto, disco quase cheio;
- **onde**: câmeras e zonas (nenhuma marcada = qualquer uma);
- **quando**: um horário (pode atravessar a madrugada) e se a casa está vazia ou com gente;
- **destino**: só registro, painel sem tocar, ou aviso no celular;
- **por onde avisar** (só no destino "aviso"): o app do painel (push), o Telegram, o e-mail, ou mais de um.

Vale a primeira regra que casar, de cima para baixo. O que não casar com nenhuma segue os
interruptores de Avisos e as opções de cada câmera, como sempre: sem regras, nada muda.

Uma regra de aviso passa por cima dos interruptores, do "só registrar" da câmera e do
horário de silêncio. Ela não passa por cima da triagem.

Teste sem câmera nem modelo: `node testes/testar-regras.js`.

### Aviso por Telegram

Além do push do painel, uma regra pode avisar por um bot do Telegram (`lib/telegram.js`):
serve para um grupo da casa, onde todo mundo recebe sem instalar o app do painel.

1. No Telegram, fale com **@BotFather**, mande `/newbot` e guarde o token que ele devolver.
2. Em **Ajustes → Avisos → Telegram**, cole o token e salve.
3. Mande `/start` para o bot (ou coloque o bot no grupo e mande `/start` lá).
4. Clique em **Achar conversa**, escolha a conversa, salve e use **Mandar um teste**.
5. Crie ou edite uma regra com destino "aviso" e marque **Telegram** em "por onde avisar".

O que sai de casa é o texto do alerta e a foto dele, anexada; nunca o vídeo nem o ao vivo.
O token fica no `nvr.config.json` e não volta para o navegador. O gravador só faz
chamadas de saída para `api.telegram.org`: não abre porta nem recebe comando pelo bot.

O Telegram só recebe o que uma regra mandar; sem regra, os avisos saem só pelo push. Se
uma regra pedir Telegram com o bot ainda por configurar, ela avisa pelo app. Em grupo, o
bot só enxerga comandos (como `/start`), por isso o passo 3.

Teste sem bot nem internet (servidor falso local): `node testes/testar-telegram.js`.

### Aviso por e-mail

Uma regra também pode avisar por e-mail (`lib/email.js`): o gravador fala SMTP direto com
o servidor da conta, sempre com TLS (SSL na 465 ou STARTTLS na 587), sem biblioteca.

1. Use uma conta só para o gravador. No Gmail, ligue a verificação em duas etapas e crie
   uma **senha de app** (Conta Google → Segurança → Senhas de app); no Outlook, idem.
2. Em **Ajustes → Avisos → E-mail**, escolha o provedor (ou "Outro" e preencha servidor,
   porta e segurança), a conta, a senha de app e para quem mandar (até 5 endereços).
3. Salve e use **Mandar um teste**.
4. Numa regra com destino "aviso", marque **E-mail** em "por onde avisar".

Sai de casa o texto do alerta e a foto anexada, nunca o vídeo nem o ao vivo. A senha fica
no `nvr.config.json` e não volta para o navegador. Para o provedor não bloquear a conta,
há um teto de 30 e-mails por hora: o que passar não sai por e-mail (os outros canais da
regra seguem) e o painel mostra quantos ficaram de fora. Se nenhum canal marcado numa
regra estiver configurado, ela avisa pelo app.

Teste sem conta nem internet (servidor SMTP falso local, com TLS de verdade se houver
`openssl`): `node testes/testar-email.js`.

### Zonas

O botão **“Zonas”** fica no próprio card da câmera (ao lado de “Ao vivo” e
“Editar”). Ele abre a foto atual dela e você marca os cantos da área com o
dedo/mouse. Conta o **pé** da pessoa (a base da caixa), não
o centro: é onde ela pisa que decide se está no portão ou na calçada do vizinho.

- Sem nenhuma zona, a câmera inteira gera alerta.
- Com zonas, quem está fora delas é ignorado em silêncio.
- **“Testar agora”** olha a câmera na hora e desenha as pessoas achadas com o
  pé marcado, para conferir a zona sem esperar alguém passar.

As zonas são guardadas em 0..1, então continuam válidas se você trocar a
resolução do stream.

### Quem está em casa

Vem do **celular no Wi-Fi**, não da câmera. Numa sub-stream 800×448 um rosto a 5 m
tem uns 20 px: reconhecimento facial não teria com o que trabalhar. Já o celular
carrega um identificador estável o dia todo, funciona no escuro, atravessa parede
e não grava imagem de ninguém.

O servidor manda um pacote UDP para cada IP da faixa (o Windows precisa resolver o
MAC para enviar, e isso enche a tabela ARP) e lê `arp -a` **uma vez**. São 254
pacotes e um processo, em vez de 254 pings.

Em **Quem está em casa** você cadastra cada morador. Há dois jeitos de informar o
aparelho:

- **“📱 É este aparelho”** — abra este painel **no próprio celular**, pelo Wi-Fi de
  casa (`http://IP-DO-PC:8080`), e toque no botão. O servidor olha o IP de quem
  fez o pedido e traduz para MAC pela tabela ARP. Nenhum navegador entrega o MAC
  do aparelho (nenhum, em nenhum sistema — é bloqueado por privacidade), então
  essa volta pelo servidor é o jeito de fazer isso sem caçar o endereço nas
  configurações do telefone. Pelo túnel não funciona: o que chega lá é o IP
  público, que não diz qual aparelho é.
- **Escolher na lista** dos aparelhos vistos na última varredura.

Duas ressalvas honestas:

- O **iPhone usa um MAC privado por rede**. Ele é estável para o seu Wi-Fi, mas
  não é o MAC “de verdade” do aparelho: pegue o que aparece na lista, com o
  celular conectado em casa.
- Celular **dorme o Wi-Fi** e some da tabela por minutos com a pessoa em casa.
  Por isso “saiu” só vale depois de **12 minutos** sumido. Um alerta de saída
  errado é pior que um alerta atrasado.

### Avisos no celular (Web Push)

Sem biblioteca: o `crypto` do Node faz o VAPID (JWT ES256, RFC 8292) e a cifragem
`aes128gcm` (RFC 8291) — o conteúdo vai cifrado para a chave do aparelho, então
nem a Apple nem o Google leem “pessoa no portão”. A foto do alerta viaja como
imagem grande do aviso, com a pessoa já circulada.

As chaves VAPID nascem sozinhas no primeiro uso e ficam no `nvr.config.json`.
**Não as apague**: trocar a chave obriga todo aparelho a se inscrever de novo.

Push exige **contexto seguro**. Em `http://IP-da-LAN:8080` o navegador nem
oferece, então o app de verdade é o **painel remoto** pelo túnel (HTTPS) —
veja [painel/README.md](../painel/README.md). No painel local o botão só funciona
em `localhost`.

Em **Avisos no celular** dá para escolher o que notifica e um horário de silêncio.
O silêncio **não cala** pessoa detectada nem câmera cega: é de madrugada que eles
importam.

### O que isto não faz

- **Não diz quem é** pela câmera. Nome só vem da presença por Wi-Fi.
- **Não conta quem entrou e saiu** pelo portão. Contar cruzamentos exige seguir a
  pessoa entre quadros, e duas pessoas juntas viram uma. O contador da casa é o
  da presença, que é confiável.
- **Não entende cena** (“tem louça na pia”). Isso pede um modelo de visão com
  linguagem, que é o degrau seguinte.

### Retenção dos eventos

Eventos são minúsculos (uma linha JSON em `<pasta destino>\events\AAAA-MM-DD.jsonl`),
então duram mais que o vídeo: `eventRetentionDays` são **30 dias** por padrão,
contra 7 das gravações. Dá para olhar “quando foi que sumiu a bicicleta” depois de
o vídeo já ter ido. As fotos ficam em `events\snaps\` com teto de 512 MB.

## API (resumo)

- `GET /api/state` — config, status de gravação, disco, resumo das gravações, logs
- `POST /api/sync/start` · `POST /api/sync/stop`
- `POST /api/settings` — retenção, espaço livre mínimo, pasta, segmento, ffmpeg, senha
- `POST /api/cameras` · `DELETE /api/cameras/:id`
- `GET /api/live/:id/:stream/stream.m3u8` — HLS ao vivo (`:stream` 0=HD, 1=SD;
  omitir usa o `liveStream` da câmera)
- `POST /api/cleanup` — aplica a retenção agora (idade + espaço) e limpa as miniaturas
- `GET /api/recordings/:id` — lista os arquivos com `startMs` (lido do nome) e
  `durationMs` (pelo mtime, limitado ao tamanho do segmento): é o que situa cada
  gravação na linha do tempo do painel
- `GET /api/recordings/:id/download?file=...`
- `GET /api/recordings/:id/play/:arquivo/:inicio/index.m3u8` — assiste a gravação: HLS H.264
  convertido sob demanda (GPU se `liveHardware: "cuda"`) a partir de `:inicio` segundos.
  A conversão é limitada a 4× tempo real (`-readrate`), com os primeiros 15 s sem freio
  para o playlist sair na hora: sem isso o ffmpeg convertia o resto do arquivo inteiro
  na frente do player — 73× tempo real, 463 MB de `.ts` em 25 s para assistir 10 s
- `GET /api/recordings/:id/thumb/:arquivo/:segundos` — um quadro JPEG (342x192) daquele
  instante, para a tira de quadros da linha do tempo. Fica guardado em
  `<pasta destino>\.thumbs\<camera>\<arquivo>\<segundos>.jpg` e a retenção apaga junto
  com a gravação. No máximo 2 `ffmpeg` por vez; com a fila cheia responde `503` e o
  painel pede de novo
- `GET /api/cameras/:id/snapshot?stream=0|1` — foto atual
- `GET /api/cameras/:id/controls` — o que a câmera suporta + luz e volume atuais
  (luz/volume só nas Xiongmai)
- `POST /api/cameras/:id/ptz` `{command, action: "start"|"stop"}` · `/light` `{mode, brightness}` ·
  `/volume` `{volume}` · `/reboot`
- `POST /api/cameras/:id/zones` `{zones: [{name, points: [[x,y], ...]}]}` — zonas em 0..1
  (o campo `notify` da câmera, em `POST /api/cameras`, separa registrar de avisar)
- `GET /api/events?since=&limit=&cam=&type=` — alertas (mais novos primeiro). Com
  `tudo=1` vem a **auditoria**: também o que a triagem deixou de fora, cada um com
  `triagem: { passa: false, regra, motivo }`
- `GET /api/events/:foto/snap` — a foto do alerta, com a pessoa já circulada
- `POST /api/events/seen` `{ids}` — marca como lidos (uma marca d'água, que sobrevive ao reinício)
- `GET /api/detect/probe/:id` — o que o firmware da câmera sabe detectar
- `POST /api/detect/test/:id` — analisa a câmera agora e devolve as pessoas com as caixas
- `GET /api/discover` — câmeras encontradas na rede (~3,5 s), já casadas com as cadastradas
- `POST /api/discover/test` `{ip, model, user, pass}` — testa a senha; devolve `{ok, erro, foto}` (foto em base64)
- `GET /api/presence` · `POST /api/presence/scan` — quem está em casa
- `POST /api/people` `{name, macs}` · `DELETE /api/people/:id`
- `GET /api/push/key` · `POST /api/push/subscribe` · `/unsubscribe` · `/test`
- WebSocket `/api/cameras/:id/live?stream=0|1` — ao vivo com áudio (MSE/WebRTC do go2rtc)
- WebSocket `/api/cameras/:id/talk` — microfone: envie PCM 16 bits, 8 kHz, mono → alto-falante

O ao vivo com áudio usa o **go2rtc** (`C:\CameraGravacoes\bin\go2rtc.exe`), iniciado pelo próprio
servidor com um `go2rtc.yaml` gerado a partir do `nvr.config.json` (fica fora do git). A API do
go2rtc escuta só em `127.0.0.1`; o acesso passa pelo login do painel. WebSockets só são aceitos da
mesma origem ou das origens em `allowedOrigins`.

## Retenção e espaço em disco

Duas travas, e vale a que apertar primeiro:

- **Idade**: apaga `.mkv` com mais de `retentionDays` dias (padrão 7).
- **Espaço** (`minFreeGB`, padrão 15): se o volume ficar com menos que isso livre,
  apaga as gravações **mais antigas de qualquer câmera** até folgar. A retenção por
  dias sozinha não protege de disco cheio — aqui, 3 câmeras a ~285 MB/h pedem ~48 GB
  para 7 dias — e quando o volume enche o ffmpeg simplesmente para de gravar. Perder
  a ponta velha do histórico custa menos que ficar sem gravar. O segmento que está
  sendo gravado nunca é apagado, e se o espaço livre não puder ser lido a guarda
  **não age** (um "0 livre" vindo de erro apagaria gravação boa). `0` desliga.

O espaço livre vem do `fs.statfs` (~2 ms). O PowerShell que fazia isso levava ~620 ms
e nascia um processo por consulta — e o painel consulta a cada 30 s, por aba aberta;
ele ficou só como reserva para Node < 18.15.

O cache de miniaturas tem teto em `thumbCacheMB` (padrão 512): acima dele caem as
menos recentes. Navegar no zoom de 15 s gera 240 quadros por hora de gravação, então
o caso comum é de poucos MB, mas o teto evita a surpresa.

## Se a gravação parar sozinha

Um `ffmpeg` que perde a câmera **sem** a conexão cair direito (PC suspenso, Wi-Fi da
câmera oscilando) fica pendurado para sempre: vivo, sem gravar nada, e por estar vivo
ninguém o substituía. Três travas cuidam disso:

- **Timeout de RTSP** (`-timeout 20s`): o ffmpeg desiste sozinho e sai com erro.
- **Watchdog**: o ffmpeg reporta progresso a cada segundo; 60 s sem nenhum sinal e o
  servidor o derruba e sobe outro.
- **Volta da suspensão**: um salto no relógio entre dois tiques de 15 s denuncia que o
  PC dormiu — a captura inteira (gravação + go2rtc) é religada na hora.

Câmera que não volta não vira tentativa infinita a cada 5 s: a espera cresce até 1 min.
Tudo isso aparece nos logs do painel (`[rec]`, `[sys]`).

Para religar tudo na mão (PowerShell **como Administrador**, porque a tarefa roda
como SYSTEM) — ele também mata `ffmpeg`/`go2rtc`/`cloudflared` órfãos e mostra o
último arquivo de cada câmera:

```powershell
powershell -ExecutionPolicy Bypass -File C:\CameraGravacoes\web\restart-nvr.ps1
```

## Acesso pelo celular / outra máquina

Por padrão o servidor escuta em todas as interfaces (porta `8080`). Para acessar de
outro aparelho na LAN, libere a porta no firewall do Windows (PowerShell **admin**):

```powershell
New-NetFirewallRule -DisplayName 'CameraNVR' -Direction Inbound -Protocol TCP -LocalPort 8080 -Action Allow
```

Depois acesse `http://IP-DO-PC:8080`. **Defina uma senha** no painel antes de expor.

## Segurança

- Senhas das câmeras ficam em `nvr.config.json` (texto puro, necessário para o RTSP),
  fora do git. Só quem acessa o Windows as vê.
- A senha do painel é opcional e vale para toda a LAN — use se for liberar no firewall.
- Não exponha este painel na internet sem uma camada extra (VPN/reverse proxy com TLS).

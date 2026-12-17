# Como montar isto na sua casa

Um guia do zero: de "comprei umas câmeras Wi-Fi baratas" até "o celular avisa
quando alguém entra pelo portão e diz quem da casa está em casa". Tudo roda num
PC Windows seu, sem mensalidade e sem mandar vídeo para a nuvem de ninguém.

Leva uma tarde. As partes marcadas como **opcional** podem ficar para depois.

---

## O que você vai ter no fim

- **Gravação 24/7** de cada câmera, em arquivos de 1 hora, com apagamento automático
  dos antigos (por idade e por falta de espaço).
- **Ao vivo** no navegador, com até 4 câmeras lado a lado, áudio e — nas câmeras
  Xiongmai — falar pelo alto-falante, mover (PTZ) e acender a luz.
- **Alerta de pessoa**: o PC olha as câmeras e, quando aparece gente dentro de uma
  área que você desenhou (o portão, não a rua), registra com foto e avisa no celular.
- **Quem está em casa**: pelo celular de cada morador conectado no Wi-Fi.
- **Acesso de fora de casa** (opcional), mesmo com a operadora bloqueando portas.
- **App no celular** com notificação (opcional), instalável no Android e no iPhone.

## O que você precisa

| Item | Para quê | Observação |
|---|---|---|
| PC com **Windows 10/11** que fique ligado | é o gravador | um notebook velho serve; o que pesa é o disco |
| **Câmeras IP** com RTSP | a imagem | testado com Xiongmai/XMeye (app **iCSee**) e **Yoosee** |
| **Disco** | as gravações | ~285 MB por hora por câmera em SD: 3 câmeras × 7 dias ≈ 48 GB |
| **Node.js 18+** | o servidor | [nodejs.org](https://nodejs.org) |
| **ffmpeg** | gravar, converter, analisar | `winget install Gyan.FFmpeg` |
| **go2rtc** | ao vivo com áudio | [github.com/AlexxIT/go2rtc/releases](https://github.com/AlexxIT/go2rtc/releases) |
| Um **domínio na Cloudflare** | só se quiser acesso de fora | opcional |

Não precisa de placa de vídeo: o detector roda na CPU e custa, medido, uns 30% de
**um** núcleo para três câmeras.

---

## 1. Coloque as câmeras na rede

Instale as câmeras pelo app delas (iCSee ou Yoosee), no mesmo Wi-Fi do PC. Você
**não** precisa descobrir o IP: o painel acha as câmeras sozinho (passo 3). O que
você precisa saber é **a senha certa:**
  - **Xiongmai / iCSee:** é a **senha do dispositivo** que você definiu no app
    (usuário `admin` por padrão) — **não** é a senha da sua conta/e-mail do app.
  - **Yoosee:** ative o modo **NVR** da câmera no app e defina uma senha.
    Usuário: `admin`.

Também não precisa fixar o IP no roteador: o painel guarda o MAC de cada câmera
e, se o roteador trocar o IP dela depois de uma queda de luz, reencontra e religa
a gravação sozinho.

## 2. Instale o programa

1. Crie a pasta `C:\CameraGravacoes` e dentro dela `bin`.
2. Copie para `C:\CameraGravacoes\bin\`: `ffmpeg.exe`, `ffprobe.exe` e `go2rtc.exe`.
3. Baixe este repositório e copie a pasta `web` para `C:\CameraGravacoes\web`.
4. Crie a configuração:
   ```powershell
   cd C:\CameraGravacoes\web
   copy nvr.config.example.json nvr.config.json
   ```
   Pode deixar a lista de câmeras vazia — dá para cadastrar pelo painel.
5. Rode uma vez para ver se sobe:
   ```powershell
   node server.js
   ```
   Abra **http://localhost:8080**.

> `nvr.config.json` vai guardar as senhas das câmeras em texto puro (o RTSP exige).
> Ele está no `.gitignore` — nunca publique esse arquivo.

## 3. Cadastre as câmeras e deixe gravando 24/7

No painel, **+ Adicionar câmera**. O assistente faz o resto em três passos:

1. **Procurar** — em uns 4 segundos aparecem as câmeras da sua rede, com o modelo
   já identificado. As que já estão cadastradas aparecem apagadas.
2. **Senha** — escolha a câmera, dê um nome e digite a senha. **Testar** conecta na
   câmera e, se a senha estiver certa, **mostra a imagem dela ali mesmo**. Se
   estiver errada, diz — e diz se é a senha errada ou a câmera que não respondeu.
3. **Pronto** — ela já começa a gravar (em SD: HD de uma câmera Wi-Fi come ~10 GB
   por dia), e o assistente oferece desenhar a zona de alerta.

Teste uma vez por clique e com calma: vários erros de senha seguidos **bloqueiam**
o usuário da câmera por alguns minutos.

Se a sua câmera não aparecer, **Não achei — digitar o IP** abre o cadastro manual.

Em **Gravação**, ajuste:

- **Retenção (dias)** — quanto tempo guardar.
- **Espaço livre mínimo (GB)** — se o disco apertar, apaga as gravações mais antigas
  antes do prazo. Sem isso, disco cheio faz a gravação **parar em silêncio**.

Para gravar mesmo sem ninguém logado no Windows, registre a tarefa (PowerShell
**como Administrador**):

```powershell
powershell -ExecutionPolicy Bypass -File C:\CameraGravacoes\web\install-web.ps1 -System
```

Isso cria a tarefa **CameraNVR**, que sobe o servidor junto com o Windows. Para
reiniciar depois de mudar algo, também como Administrador:

```powershell
powershell -ExecutionPolicy Bypass -File C:\CameraGravacoes\web\restart-nvr.ps1
```

> **Suspender não é desligar.** Se o PC dormir, a gravação para. Desative a
> suspensão nas opções de energia do Windows.

---

## 4. Alerta de pessoa

### Ligar o detector

```powershell
cd C:\CameraGravacoes\web
npm install
```

Isso instala o `onnxruntime-node`, a única dependência do projeto — e ela é
opcional: se falhar, o NVR continua gravando normalmente.

Baixe o modelo **YOLO11n** (~11 MB) para `C:\CameraGravacoes\bin\yolo11n.onnx`:
[yolo11n.onnx](https://github.com/ultralytics/assets/releases/download/v8.3.0/yolo11n.onnx).

Reinicie. Em **Detecção** o painel deve dizer "✔ modelo pronto".

### Como ele funciona

A cada poucos segundos (padrão: 3) o PC pega um quadro de cada câmera e pergunta
ao modelo "tem gente aqui, e onde?". Se o **pé** da pessoa estiver dentro de uma
zona que você desenhou, vira um alerta com a foto e a pessoa circulada.

Por que não usar o alarme de movimento da própria câmera, que seria de graça? Porque
nas câmeras em que isto foi testado ele **não funciona**: com a detecção humanoide
ligada no firmware, as câmeras não mandaram nenhum alarme em 4 minutos com gente
passando na frente. Um gatilho que falha calado é pior que um que gasta um pouco de
CPU. (O modo "Só o alarme da câmera" continua disponível, se a sua mandar.)

### Desenhe as zonas — é o passo que mais importa

No card da câmera, **Zonas**. Clique nos cantos da área e **Concluir zona**.

Três regras, todas aprendidas na prática:

1. **Desenhe só o lado de dentro.** Uma zona que pega a rua atrás do portão vira
   notificação a cada pessoa que passa na calçada — num teste real, uns 20 alertas
   por hora. O certo é o pátio e o vão do portão, sem nada além da grade.
2. **Leve a zona até a borda de baixo da imagem.** Quem está perto da câmera tem os
   pés no limite do quadro. O editor gruda sozinho na borda os cantos que você marca
   perto dela.
3. **Não faça a zona pequena demais.** Uma faixa fininha nunca recebe o pé de
   ninguém, e o alerta some sem dizer por quê. O painel avisa quando uma zona tem
   menos de 3% do quadro.

Depois, **Testar agora**: o painel olha a câmera na hora e desenha as pessoas
achadas, com um ponto no pé. Ponto dentro da zona = vai alertar.

### Ajuste fino

- **Confiança mínima.** O padrão (0,45) aceita quase tudo. Numa tarde medida: gente
  perto da câmera saiu com 0,80–0,93; gente passando na rua, 0,45–0,70; e um
  **cachorro preto sentado** saiu como "pessoa" com 0,64. Subir para **0,70** separou
  os três. À noite, no infravermelho, a confiança cai — confira os primeiros alertas
  noturnos antes de subir mais.
- **Analisar a cada (s).** 3 s pega quem entra pelo portão (fica visível por muito
  tempo). Quem atravessa o quadro correndo, em 1–2 s, pode escapar. Menos segundos
  pega mais gente e gasta mais CPU, na mesma proporção.
- **Registrar ≠ avisar.** Cada câmera tem "Avisar no celular". Numa câmera **interna**
  (cozinha, sala) desmarque: a pessoa entra e sai do quadro o dia todo e cada volta
  seria uma notificação. Ela continua registrando no feed.

### Como saber se está funcionando

Cada card de câmera tem uma linha de estado:

```
🟢 olhando o vídeo · um quadro a cada 3s · última pessoa vista 12s atrás · 1 zona
```

Passe na frente da câmera. Se "última pessoa vista" mudar, o detector enxergou você.
Se mudou mas o alerta não saiu, o problema é a **zona** (seu pé não estava dentro).
Se não mudou, o problema é a imagem ou o modelo.

---

## 5. Quem está em casa

Em **Quem está em casa › + Morador**, ponha o nome. Para ligar o morador ao celular
dele, o jeito fácil:

1. No celular do morador, **conectado no Wi-Fi de casa**, abra `http://IP-DO-PC:8080`.
2. **+ Morador** (ou abra o dele) › **📱 É este aparelho** › **Salvar**.

O servidor descobre o MAC do celular pelo IP de quem fez o pedido. Nenhum navegador
entrega o MAC sozinho, por isso esse botão só funciona de dentro de casa.

Duas coisas a saber:

- **Celular moderno usa MAC privado por rede.** O endereço que o painel vê é estável
  no seu Wi-Fi, mas não é o que aparece em "Sobre o telefone". Use o botão, não
  copie o MAC das configurações.
- **"Saiu" demora 12 minutos.** Celular dorme o Wi-Fi e some da rede por minutos com
  a pessoa em casa; o painel só considera que saiu depois de um bom tempo sumido.

Se o celular não abrir o painel, libere a porta no firewall do PC (Administrador):

```powershell
New-NetFirewallRule -DisplayName 'CameraNVR' -Direction Inbound -Protocol TCP -LocalPort 8080 -Action Allow
```

**Numa casa dividida, combine antes.** Câmera interna e aviso de "fulano chegou"
dizem respeito a todo mundo que mora ali — não só a quem instalou.

---

## 6. Acesso de fora de casa (opcional)

Muita operadora usa **CGNAT**: não existe porta para abrir no roteador. O jeito que
funciona assim mesmo é o **Cloudflare Tunnel** — o PC abre uma conexão de saída para
a Cloudflare, e o seu endereço público chega nele por dentro dela.

1. **Defina a senha do painel primeiro** (em **Gravação**). O servidor se recusa a
   abrir o túnel sem senha.
2. Coloque seu domínio na Cloudflare e baixe o `cloudflared.exe` para
   `C:\CameraGravacoes\bin\`.
3. Crie o túnel:
   ```powershell
   cloudflared tunnel login
   cloudflared tunnel create camera-nvr
   cloudflared tunnel route dns camera-nvr nvr.SEUDOMINIO.com
   ```
4. Crie `C:\CameraGravacoes\cloudflared\config.yml`:
   ```yaml
   tunnel: camera-nvr
   credentials-file: C:\CameraGravacoes\cloudflared\<id-do-tunel>.json
   ingress:
     - hostname: nvr.SEUDOMINIO.com
       service: http://localhost:8080
     - service: http_status:404
   ```
   (copie para essa pasta o `.json` de credenciais que o `create` gerou)
5. Reinicie o NVR. O próprio servidor sobe o `cloudflared` e o religa se cair.

Use uma senha forte: o painel fica na internet.

## 7. O app no celular e as notificações (opcional)

Avisos no celular exigem **HTTPS** — ou seja, o endereço do túnel, não o IP de casa.

- **Android:** abra `https://nvr.SEUDOMINIO.com` no Chrome. Em **Avisos no
  celular**, **Ativar neste aparelho**. Instalar o app é opcional no Android (dá
  ícone próprio e tela cheia) — os avisos funcionam sem instalar.
- **iPhone (iOS 16.4+):** abra no Safari, **Compartilhar › Adicionar à Tela de
  Início**, abra pelo ícone novo e só então **Ativar**. O Safari não deixa um site
  comum pedir notificação.

Toque em **Testar** para receber um aviso de teste. A foto do alerta aparece na
própria notificação, com a pessoa circulada.

Existe também um painel só de visualização, pensado para o celular (em `painel/`),
que pode ser publicado na Vercel — veja [painel/README.md](../painel/README.md).

---

## Quando algo dá errado

| Sintoma | Causa provável | O que fazer |
|---|---|---|
| Gravação parou | PC suspendeu ou disco cheio | Veja **Registro** no painel; desative a suspensão |
| Câmera mudou de IP | Queda de luz, roteador | Nada: o painel reencontra pelo MAC em até 1 min e registra o evento |
| Card diz "offline" | Senha errada ou câmera fora da rede | **Editar** › confira a senha; veja se ela aparece no **+ Adicionar câmera** |
| Câmera não aparece no assistente | Outra rede, desligada, ou modelo que não responde | Confira o Wi-Fi dela; use **Não achei — digitar o IP** |
| "modelo indisponível" | Faltou `npm install` ou o `.onnx` | Veja o passo 4 |
| Alerta não chega, "nenhuma pessoa vista ainda" | Detector não enxerga | Confira a linha do card; **Testar agora** na zona |
| Pessoa vista, mas sem alerta | O pé está fora da zona | Redesenhe a zona (até a borda de baixo) |
| Alerta de gente na rua | A zona inclui a rua | Zona só do lado de dentro; suba a confiança |
| Alerta com o cachorro | Animal confundido com gente | Confiança mínima 0,70 |
| Notificação demais da cozinha | Câmera interna avisando | Desmarque "Avisar no celular" nela |
| Painel "quebrado" pelo endereço do túnel | Navegador com o CSS antigo em cache | `Ctrl+Shift+R` uma vez |
| Morador sempre "fora" | MAC errado | Cadastre com **É este aparelho**, no Wi-Fi de casa |
| Túnel não sobe | Painel sem senha | Defina a senha |

## O que isto não faz

- **Não reconhece rostos.** Uma câmera de portão em qualidade SD tem uns 20 pixels
  num rosto a 5 metros. Quem é quem vem só do celular no Wi-Fi.
- **Não conta quem entrou e saiu pelo portão.** Isso exigiria seguir cada pessoa
  entre quadros. O "quantos em casa" vem da presença no Wi-Fi.
- **Não entende a cena** ("tem louça na pia"). É o próximo passo possível.

Para os detalhes técnicos de cada parte, veja [web/README.md](../web/README.md).

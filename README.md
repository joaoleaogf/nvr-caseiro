# nvr-caseiro

Um NVR completo para câmeras IP baratas, rodando num PC comum de casa.
Grava 24/7, avisa quando alguém entra pelo portão, sabe quem está em casa e abre
no celular de qualquer lugar. Sem mensalidade, sem placa de vídeo, e as gravações
ficam no seu disco.

> **Quer montar?** O passo a passo, do zero, está em
> **[docs/COMO-MONTAR.md](docs/COMO-MONTAR.md)**. Leva uma tarde.

## O que ele faz

| | |
|---|---|
| **Instalar câmera** | acha as câmeras da rede em ~4 s, testa a senha mostrando a imagem; se o roteador trocar o IP, reencontra pelo MAC |
| **Gravar 24/7** | um arquivo por hora, sem recodificar (quase 0% de CPU); apaga o antigo por idade e por espaço livre |
| **Não parar calado** | timeout no RTSP, vigia de progresso e religamento ao voltar da suspensão |
| **Ao vivo** | até 4 câmeras lado a lado, com áudio; falar pelo alto-falante, mover (PTZ) e acender a luz |
| **Gravações** | linha do tempo com miniaturas, de 1× a 8×, baixar o trecho |
| **Alerta de pessoa** | YOLO na CPU (~30% de um núcleo para 3 câmeras); só dispara se o pé estiver dentro da zona que você desenhou |
| **Triagem e regras** | o que vira aviso e para quem: app (Web Push), Telegram ou e-mail; veículos e animais opcionais |
| **Quem está em casa** | pelo celular de cada morador no Wi-Fi, sem reconhecer rosto |
| **De fora de casa** | Cloudflare Tunnel (funciona com CGNAT) e painel instalável como app |

Testado com câmeras **Xiongmai / XMeye (app iCSee)** e **Yoosee**.

## Como é montado

```
câmeras ──RTSP──▶ PC de casa (web/)
                   ├─ ffmpeg grava em .mkv de 1 h
                   ├─ Node.js: API, painel local, detecção, alertas
                   └─ go2rtc: ao vivo com áudio
                        │ conexão de saída (cloudflared)
                        ▼
                  painel/ na Vercel ──▶ celular
```

| Pasta | O que é |
|---|---|
| [`web/`](web/README.md) | o gravador: servidor Node.js puro (a única dependência, `onnxruntime-node`, é opcional) |
| [`painel/`](painel/README.md) | a tela, servida pelo próprio gravador em casa ou pela Vercel de fora; `painel/api/` é o hub opcional de login com Google e convites |
| [`docs/`](docs/COMO-MONTAR.md) | guia de montagem |

Feito para **Windows 10/11** (o gravador precisa enxergar a rede das câmeras).

## Antes de publicar o seu

- Troque `exemplo.com.br` pelo seu domínio: `painel/vercel.json` (CSP),
  `painel/api/hub.js`, `web/lib/config.js` (`hubUrl`) e as páginas `privacidade.html` e `termos.html`.
- `nvr.config.json` guarda as senhas das câmeras em texto puro e está no `.gitignore`.
  Nunca publique esse arquivo.
- Defina a senha do painel antes de abrir o túnel. Sem senha, o servidor se recusa a abri-lo.

## O que ele não faz

- Não reconhece rostos. Quem é quem vem só do celular no Wi-Fi.
- Não guarda vídeo em nenhuma nuvem: os avisos levam texto e foto, e o vídeo só sai
  de casa enquanto alguém assiste ao vivo de fora.

Câmera e aviso de "fulano chegou" dizem respeito a todo mundo que mora na casa ou é
filmado por ela. Combine antes.

## Licença

[AGPL-3.0](LICENSE).

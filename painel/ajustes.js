// Aba Ajustes: tudo o que se mexe duas vezes por mes -- cameras, moradores,
// avisos, IA, gravacao, deteccao, acesso e o registro. So o dono ve (o gravador
// tambem recusa as rotas de configuracao para os outros papeis).
//
// Carregada so quando alguem abre a aba: quem so assiste nao baixa nada disto.
// Recebe do app.js o que ele ja tem (api, mediaUrl, toast...) em vez de repetir.

let ctx = null;          // { api, mediaUrl, toast, LOCAL, hub(), apiBase() }
let st = null;           // /api/state completo (sem ?view=1)
let timer = null;
let montado = false;

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const h = (t) => String(t == null ? '' : t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const bytes = (b) => {
  if (!b) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; b = Number(b);
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return b.toFixed(b < 10 && i > 0 ? 1 : 0) + ' ' + u[i];
};
const ha = (ts) => {
  if (!ts) return 'nunca';
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60) return `há ${s}s`;
  if (s < 3600) return `há ${Math.floor(s / 60)} min`;
  if (s < 86400) return `há ${Math.floor(s / 3600)} h`;
  return `há ${Math.floor(s / 86400)} d`;
};
const hora = (ts) => new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
// editando um formulario: a atualizacao de 5 s nao pode apagar o que se digita
const editando = (form) => form && document.activeElement && form.contains(document.activeElement);

export async function abrir(c) {
  ctx = c;
  if (!montado) montar();
  await atualizar();
  clearInterval(timer);
  timer = setInterval(() => { if (!document.hidden) atualizar(); }, 5000);
}
export function fechar() { clearInterval(timer); timer = null; }

async function atualizar() {
  try { st = await ctx.api('state'); } catch (_) { return; }
  render();
}

// =============================================================================
//  MARCACAO
// =============================================================================
const SECOES = [
  ['cameras', 'Câmeras'], ['moradores', 'Moradores'], ['avisos', 'Avisos'], ['ia', 'IA'],
  ['gravacao', 'Gravação'], ['deteccao', 'Detecção'], ['acesso', 'Acesso'], ['registro', 'Registro']
];

function montar() {
  montado = true;
  const v = $('#viewAjustes');
  v.innerHTML = `
  <div class="aj">
    <nav class="aj-nav glass" aria-label="Seções dos ajustes">
      ${SECOES.map(([id, nome]) => `<a href="#aj-${id}" data-aj-ir="${id}">${nome}</a>`).join('')}
    </nav>

    <section class="aj-sec" id="aj-cameras">
      <div class="aj-cab"><h2>Câmeras</h2><button type="button" class="btn btn-lamp" id="ajAddCam">+ Adicionar câmera</button></div>
      <div id="ajCams" class="aj-cams"></div>
    </section>

    <section class="aj-sec" id="aj-moradores">
      <div class="aj-cab"><h2>Moradores</h2>
        <div class="aj-botoes"><button type="button" class="btn" id="ajScan">Varrer a rede agora</button>
        <button type="button" class="btn btn-lamp" id="ajAddPessoa">+ Morador</button></div></div>
      <div class="glass aj-card">
        <div id="ajPessoas" class="aj-pessoas"></div>
        <p id="ajPresenca" class="aj-ajuda"></p>
        <p class="aj-ajuda">Quem está em casa vem do celular no Wi-Fi (nada de reconhecer rosto). É isso que decide "avisar só com a casa vazia" e a privacidade das câmeras de dentro.</p>
      </div>
    </section>

    <section class="aj-sec" id="aj-avisos">
      <div class="aj-cab"><h2>Avisos no celular</h2><button type="button" class="btn" id="ajPushTeste">Mandar um teste</button></div>
      <div class="glass aj-card">
        <p id="ajAparelhos" class="aj-ajuda"></p>
        <p class="aj-ajuda">Para receber neste aparelho, use "Ativar" na aba Alertas.</p>
        <form id="ajNotify" class="aj-form">
          <div class="aj-checks">
            <label class="aj-check"><input type="checkbox" name="person"> Pessoa detectada</label>
            <label class="aj-check"><input type="checkbox" name="arrival"> Alguém chegou</label>
            <label class="aj-check"><input type="checkbox" name="departure"> Alguém saiu</label>
            <label class="aj-check"><input type="checkbox" name="tamper"> Câmera sem imagem</label>
            <label class="aj-check"><input type="checkbox" name="offline"> Câmera sem sinal por 5 min (e quando volta)</label>
            <label class="aj-check"><input type="checkbox" name="disco"> Disco quase cheio</label>
          </div>
          <div class="aj-linha">
            <label class="aj-check"><input type="checkbox" name="resumo"> Resumo do dia às</label>
            <input name="resumoHora" type="time" aria-label="Horário do resumo" class="aj-curto">
          </div>
          <div class="aj-linha">
            <label class="aj-campo">Silêncio de <input name="quietFrom" type="time"></label>
            <label class="aj-campo">até <input name="quietTo" type="time"></label>
          </div>
          <p class="aj-ajuda">O silêncio só cala chegada, saída e resumo. Pessoa detectada, câmera cega ou sem sinal continuam valendo — é de madrugada que eles importam.</p>
          <div class="aj-botoes"><button type="submit" class="btn btn-lamp">Salvar avisos</button></div>
        </form>
      </div>

      <div class="glass aj-card">
        <p class="aj-rotulo">Telegram: avisar um grupo ou uma pessoa</p>
        <form id="ajTelegram" class="aj-form" autocomplete="off">
          <p class="aj-ajuda">1. No Telegram, fale com <b>@BotFather</b>, mande <code>/newbot</code> e cole aqui o token que ele devolver. 2. Mande <code>/start</code> para o seu bot (ou coloque o bot no grupo da casa e mande <code>/start</code> lá). 3. Clique em “Achar conversa” e escolha para onde vão os avisos.</p>
          <label class="aj-campo">Token do bot
            <input name="token" type="password" spellcheck="false"></label>
          <div class="aj-linha">
            <label class="aj-campo">Conversa
              <select name="chatId"><option value="">(nenhuma)</option></select></label>
            <button type="button" class="btn" id="ajTgAchar">Achar conversa</button>
          </div>
          <p class="aj-ajuda">O texto e a <b>foto</b> do alerta saem de casa para o Telegram — nunca o vídeo nem o ao vivo. O token fica no PC e não volta para o painel. O Telegram só recebe o que uma <b>regra</b> abaixo mandar para ele.</p>
          <p id="ajTgStatus" class="aj-ajuda"></p>
          <div class="aj-botoes">
            <button type="submit" class="btn btn-lamp">Salvar</button>
            <button type="button" class="btn" id="ajTgTestar">Mandar um teste</button>
            <button type="button" class="btn btn-quiet" id="ajTgRemover" hidden>Remover bot</button>
          </div>
        </form>
      </div>

      <div class="glass aj-card">
        <p class="aj-rotulo">E-mail: avisar uma caixa de entrada</p>
        <form id="ajEmail" class="aj-form" autocomplete="off">
          <p class="aj-ajuda">Use uma conta só para isso. No Gmail e no Outlook, a senha aqui é uma <b>senha de app</b> (Conta Google → Segurança → Senhas de app), não a senha normal.</p>
          <div class="aj-linha">
            <label class="aj-campo">Provedor
              <select name="provedor"><option value="gmail">Gmail</option><option value="outlook">Outlook / Hotmail</option><option value="outro">Outro (SMTP)</option></select></label>
            <label class="aj-campo">Servidor SMTP
              <input name="host" spellcheck="false" placeholder="smtp.exemplo.com"></label>
            <label class="aj-campo">Porta
              <input name="porta" type="number" min="1" max="65535"></label>
            <label class="aj-campo">Segurança
              <select name="seguranca"><option value="ssl">SSL (465)</option><option value="starttls">STARTTLS (587)</option></select></label>
          </div>
          <div class="aj-linha">
            <label class="aj-campo">Conta (usuário)
              <input name="usuario" spellcheck="false" autocomplete="off"></label>
            <label class="aj-campo">Senha
              <input name="senha" type="password" spellcheck="false" autocomplete="new-password"></label>
          </div>
          <label class="aj-campo">Mandar para (até 5, separados por vírgula)
            <input name="para" spellcheck="false" placeholder="voce@exemplo.com, casa@exemplo.com"></label>
          <p class="aj-ajuda">O texto e a <b>foto</b> do alerta saem de casa por e-mail — nunca o vídeo nem o ao vivo. A senha fica no PC e não volta para o painel. No máximo 30 e-mails por hora, para o provedor não bloquear a conta. O e-mail só recebe o que uma <b>regra</b> abaixo mandar para ele.</p>
          <p id="ajEmStatus" class="aj-ajuda"></p>
          <div class="aj-botoes">
            <button type="submit" class="btn btn-lamp">Salvar</button>
            <button type="button" class="btn" id="ajEmTestar">Mandar um teste</button>
            <button type="button" class="btn btn-quiet" id="ajEmRemover" hidden>Remover conta</button>
          </div>
        </form>
      </div>

      <div class="glass aj-card">
        <div class="aj-cab"><p class="aj-rotulo">Regras da casa: para onde vai cada alerta</p>
          <button type="button" class="btn btn-lamp" id="ajAddRegra">+ Regra</button></div>
        <p class="aj-ajuda">Cada regra diz <b>o que</b> aconteceu, <b>onde</b>, <b>a que horas</b> e se tem gente em casa — e manda o alerta para um destino: <b>só registro</b> (fica em Alertas → Tudo), <b>painel</b> (entra na lista, sem tocar) ou <b>aviso no celular</b>. Vale a primeira regra que casar, de cima para baixo; o que não casar com nenhuma segue os interruptores acima.</p>
        <div id="ajRegras" class="aj-pessoas"></div>
        <p class="aj-ajuda">Uma regra de aviso passa por cima dos interruptores, do “só registrar” da câmera e do horário de silêncio. Ela não passa por cima da triagem (Detecção): detecção fraca continua não tocando ninguém.</p>
      </div>
    </section>

    <section class="aj-sec" id="aj-ia">
      <div class="aj-cab"><h2>Descrição por IA</h2></div>
      <div class="glass aj-card">
        <form id="ajIa" class="aj-form" autocomplete="off">
          <label class="aj-check"><input type="checkbox" name="ligado"> Descrever o alerta com IA ("entregador com caixa no portão")</label>
          <label class="aj-campo">Chave — Google Gemini (<code>AIza…</code>) ou Anthropic (<code>sk-ant-…</code>)
            <input name="chave" type="password" spellcheck="false"></label>
          <p class="aj-ajuda">Só a <b>foto</b> de um alerta que vai tocar o celular sai de casa — nunca o vídeo nem o ao vivo (no máximo 60 por hora). A chave fica no PC e não volta para o painel.</p>
          <p class="aj-ajuda"><b>Gemini</b>: grátis (aistudio.google.com), mas no plano gratuito <b>o Google pode usar as fotos para melhorar os produtos dele, com revisão humana</b>. <b>Anthropic</b>: pago (~R$ 0,004 por foto) e não usa as fotos para treinar.</p>
          <p id="ajIaStatus" class="aj-ajuda"></p>
          <div class="aj-botoes">
            <button type="submit" class="btn btn-lamp">Salvar</button>
            <button type="button" class="btn" id="ajIaTestar">Testar com o último alerta</button>
            <button type="button" class="btn btn-quiet" id="ajIaRemover" hidden>Remover chave</button>
          </div>
          <div id="ajIaOut" class="aj-ajuda"></div>
        </form>
      </div>
    </section>

    <section class="aj-sec" id="aj-gravacao">
      <div class="aj-cab"><h2>Gravação</h2>
        <div class="aj-botoes"><span id="ajRecEstado" class="aj-estado"></span>
        <button type="button" class="btn" id="ajRecBotao"></button></div></div>
      <div id="ajNumeros" class="aj-numeros"></div>
      <div class="glass aj-card">
        <form id="ajGravacao" class="aj-form">
          <div class="aj-linha">
            <label class="aj-campo">Guardar por (dias)<input name="retentionDays" type="number" inputmode="numeric" min="1" max="365"></label>
            <label class="aj-campo">Espaço livre mínimo (GB)<input name="minFreeGB" type="number" inputmode="numeric" min="0" max="10000"></label>
            <label class="aj-campo">Arquivo a cada (min)<input name="segmentMin" type="number" inputmode="numeric" min="1" max="240"></label>
          </div>
          <p class="aj-ajuda">Abaixo do espaço mínimo, as gravações mais antigas são apagadas antes do prazo — para a gravação nunca parar por disco cheio. 0 desliga.</p>
          <details class="aj-avancado"><summary>Caminhos</summary>
            <label class="aj-campo">Pasta das gravações<input name="outBase" spellcheck="false"></label>
            <label class="aj-campo">ffmpeg<input name="ffmpeg" spellcheck="false"></label>
          </details>
          <div class="aj-botoes">
            <button type="submit" class="btn btn-lamp">Salvar</button>
            <button type="button" class="btn" id="ajLimpar">Apagar as vencidas agora</button>
          </div>
        </form>
      </div>
    </section>

    <section class="aj-sec" id="aj-deteccao">
      <div class="aj-cab"><h2>Detecção de pessoas</h2></div>
      <div class="glass aj-card">
        <div id="ajModelo" class="aj-ajuda"></div>
        <form id="ajDeteccao" class="aj-form">
          <div class="aj-linha">
            <label class="aj-campo">Confiança mínima<input name="detectMinScore" type="number" inputmode="decimal" min="0.05" max="0.95" step="0.05"></label>
            <label class="aj-campo">Olhar a cada (s)<input name="detectIntervalSec" type="number" inputmode="numeric" min="1" max="60"></label>
            <label class="aj-campo">Intervalo entre análises (s)<input name="detectCooldownSec" type="number" inputmode="numeric" min="1" max="120"></label>
            <label class="aj-campo">Varrer o Wi-Fi a cada (s)<input name="presenceIntervalSec" type="number" inputmode="numeric" min="20" max="600"></label>
          </div>
          <div class="aj-checks">
            <label class="aj-check"><input type="checkbox" checked disabled> Pessoas</label>
            <label class="aj-check"><input type="checkbox" name="veiculo"> Veículos (carro, moto, ônibus, caminhão)</label>
            <label class="aj-check"><input type="checkbox" name="animal"> Animais (cachorro, gato)</label>
          </div>
          <p class="aj-ajuda">Veículo e animal não gastam processador a mais (é a mesma olhada do modelo). Eles só viram registro quando <b>chegam</b>: o carro que já estava estacionado não repete. Por padrão aparecem no painel sem tocar o celular — para avisar, crie uma regra em <b>Avisos → Regras da casa</b>.</p>
          <p class="aj-ajuda">Menos segundos pega quem passa correndo, mas gasta mais CPU (~0,3 s de processador por quadro). Confiança mais alta corta alarme falso (cachorro, sombra), mas pode perder gente de longe.</p>
          <details class="aj-avancado"><summary>Modelo</summary>
            <label class="aj-campo">Arquivo do YOLO (.onnx)<input name="yoloModel" spellcheck="false"></label>
          </details>
          <div class="aj-botoes"><button type="submit" class="btn btn-lamp">Salvar</button></div>
        </form>
      </div>

      <div class="glass aj-card">
        <p class="aj-rotulo">Triagem: o que vira alerta</p>
        <p class="aj-ajuda">Detectar e avisar são coisas diferentes. Tudo o que as câmeras virem continua gravado e aparece em <b>Alertas → Tudo</b>; a triagem só decide o que sobe para a lista de alertas e toca o celular.</p>
        <form id="ajTriagem" class="aj-form">
          <label class="aj-check"><input type="checkbox" name="ligada"> Filtrar os alertas</label>
          <div class="aj-linha">
            <label class="aj-campo">Confiança mínima (%)<input name="minScore" type="number" inputmode="numeric" min="0" max="99" step="5"></label>
            <label class="aj-campo">Tamanho mínimo da pessoa (% da altura)<input name="minAltura" type="number" inputmode="numeric" min="0" max="90" step="1"></label>
            <label class="aj-campo">Tempo mínimo no quadro (s)<input name="minSegundos" type="number" inputmode="numeric" min="0" max="300"></label>
            <label class="aj-campo">Máximo por câmera por hora<input name="maxPorHora" type="number" inputmode="numeric" min="0" max="500"></label>
          </div>
          <p class="aj-ajuda"><b>Tamanho</b> é o que separa o portão da calçada do outro lado da rua: quem está longe ocupa pouca altura do quadro. <b>Tempo</b> corta quem passa reto — o alerta só sai depois que a pessoa fica, então segura o aviso por esses segundos (0 desliga). <b>Máximo por hora</b> é o freio de enxurrada: passado o teto, o resto da hora vai só para a auditoria. 0 desliga cada um.</p>
          <p id="ajTriagemResumo" class="aj-ajuda"></p>
          <div class="aj-botoes"><button type="submit" class="btn btn-lamp">Salvar triagem</button></div>
        </form>
      </div>
    </section>

    <section class="aj-sec" id="aj-acesso">
      <div class="aj-cab"><h2>Acesso</h2></div>
      <div class="glass aj-card">
        <div id="ajVinculo"></div>
      </div>
      <div class="glass aj-card aj-qr-card">
        <div id="ajQr" class="aj-qr" aria-hidden="true"></div>
        <div>
          <p class="aj-rotulo">Abrir no celular</p>
          <p id="ajQrTexto" class="aj-ajuda"></p>
          <a id="ajQrLink" href="#" target="_blank" rel="noopener"></a>
        </div>
      </div>
      <div class="glass aj-card">
        <form id="ajSenha" class="aj-form" autocomplete="off">
          <label class="aj-campo">Senha do gravador (para quem entra sem o Google)
            <input name="password" type="password" autocomplete="new-password"></label>
          <p id="ajSenhaEstado" class="aj-ajuda"></p>
          <div class="aj-botoes"><button type="submit" class="btn btn-lamp">Trocar a senha</button>
            <button type="button" class="btn" id="ajSair">Sair deste aparelho</button></div>
        </form>
      </div>
      <p class="aj-ajuda aj-centro"><a href="https://github.com/joaoleaogf/nvr-caseiro" target="_blank" rel="noopener">Código-fonte (AGPL-3.0)</a></p>
    </section>

    <section class="aj-sec" id="aj-registro">
      <div class="aj-cab"><h2>Registro</h2></div>
      <div class="glass aj-card"><div id="ajLogs" class="aj-logs"></div></div>
    </section>
  </div>`;
  // As janelas vao direto no <body>: dentro da aba (que tem backdrop-filter)
  // o position:fixed fica preso a ela e as abas do topo passavam por cima.
  const janelas = document.createElement('div');
  janelas.id = 'ajJanelas';
  janelas.innerHTML = `
  <!-- ---------- janelas ---------- -->
  <div class="aj-modal" id="ajCamModal" hidden>
    <form id="ajCamForm" class="glass aj-janela aj-form">
      <h3 id="ajCamTitulo">Câmera</h3>
      <input type="hidden" name="id">
      <div class="aj-linha">
        <label class="aj-campo">Nome<input name="name" required></label>
        <label class="aj-campo">IP<input name="ip" inputmode="decimal" spellcheck="false" required></label>
      </div>
      <div class="aj-linha">
        <label class="aj-campo">Modelo<select name="model"><option value="xiongmai">Xiongmai / iCSee</option><option value="yoosee">Yoosee</option></select></label>
        <label class="aj-campo">Usuário<input name="user" autocomplete="off" spellcheck="false"></label>
        <label class="aj-campo">Senha<input name="pass" type="password" autocomplete="new-password" placeholder="(em branco = manter)"></label>
      </div>
      <label class="aj-campo">Avisar no celular
        <select name="avisar"><option value="always">Sempre</option><option value="empty">Só com a casa vazia</option><option value="never">Nunca (só registra no histórico)</option></select></label>
      <label class="aj-check"><input type="checkbox" name="privacy"> Privacidade: desligar a câmera enquanto tiver morador em casa</label>
      <p class="aj-ajuda">"Só com a casa vazia" e a privacidade usam quem está em casa pelo Wi-Fi — para câmera de dentro (cozinha, sala). Sem morador com aparelho cadastrado, as duas não têm efeito.</p>
      <details class="aj-avancado"><summary>Vídeo e detecção</summary>
        <div class="aj-linha">
          <label class="aj-campo">Gravar em<select name="recordStream"><option value="1">SD (leve)</option><option value="0">HD</option></select></label>
          <label class="aj-campo">Ao vivo em<select name="liveStream"><option value="1">SD (leve)</option><option value="0">HD</option></select></label>
        </div>
        <div class="aj-linha">
          <label class="aj-campo">Detecção<select name="detect"><option value="auto">Automática (olhando o vídeo)</option><option value="motion">Olhando o vídeo</option><option value="alarm">Só o alarme da câmera</option><option value="off">Desligada</option></select></label>
          <label class="aj-campo">Detectar em<select name="detectStream"><option value="1">SD</option><option value="0">HD</option></select></label>
        </div>
        <div class="aj-linha">
          <label class="aj-check"><input type="checkbox" name="invertPan"> Inverter esquerda/direita</label>
          <label class="aj-check"><input type="checkbox" name="invertTilt"> Inverter cima/baixo</label>
        </div>
        <button type="button" class="btn" id="ajProbe">O que esta câmera detecta sozinha?</button>
        <div id="ajProbeOut" class="aj-ajuda"></div>
      </details>
      <div class="aj-botoes">
        <button type="submit" class="btn btn-lamp">Salvar</button>
        <button type="button" class="btn" data-aj-fechar>Cancelar</button>
        <button type="button" class="btn btn-quiet" id="ajCamExcluir" hidden>Excluir</button>
      </div>
    </form>
  </div>

  <div class="aj-modal" id="ajWizModal" hidden>
    <div class="glass aj-janela" role="dialog" aria-labelledby="ajWizTitulo">
      <div class="aj-cab"><h3 id="ajWizTitulo">Adicionar câmera</h3>
        <ol class="aj-passos"><li data-passo="1">Procurar</li><li data-passo="2">Senha</li><li data-passo="3">Pronto</li></ol></div>
      <section class="aj-wiz" data-passo="1">
        <p class="aj-ajuda">Ligue a câmera no mesmo Wi-Fi do PC de casa (pelo app dela) e espere ela aparecer aqui.</p>
        <div id="ajWizLista" class="aj-wiz-lista"></div>
        <div class="aj-botoes"><button type="button" class="btn" id="ajWizBuscar">Procurar de novo</button>
          <button type="button" class="btn" id="ajWizManual">Não achei — digitar o IP</button></div>
      </section>
      <section class="aj-wiz" data-passo="2" hidden>
        <div id="ajWizEscolhida" class="aj-rotulo"></div>
        <form id="ajWizForm" class="aj-form">
          <label class="aj-campo">Nome<input name="name" placeholder="Portão, Garagem, Sala…" required></label>
          <div class="aj-linha">
            <label class="aj-campo">Modelo<select name="model"><option value="xiongmai">Xiongmai / iCSee</option><option value="yoosee">Yoosee</option></select></label>
            <label class="aj-campo">Usuário<input name="user" value="admin" autocomplete="off" spellcheck="false"></label>
          </div>
          <label class="aj-campo">Senha<input name="pass" type="password" autocomplete="new-password"></label>
          <p id="ajWizDica" class="aj-ajuda"></p>
          <div class="aj-botoes"><button type="submit" class="btn btn-lamp" id="ajWizTestar">Testar</button>
            <button type="button" class="btn" data-aj-voltar>Voltar</button></div>
        </form>
        <div id="ajWizResultado" class="aj-wiz-resultado"></div>
      </section>
      <section class="aj-wiz" data-passo="3" hidden>
        <p id="ajWizPronto" class="aj-rotulo"></p>
        <p class="aj-ajuda">Ela já está gravando. Desenhe a zona de alerta para receber aviso só de quem entra — sem zona, a câmera inteira conta, inclusive a rua.</p>
        <div class="aj-botoes"><button type="button" class="btn btn-lamp" id="ajWizZona">Desenhar a zona agora</button>
          <button type="button" class="btn" data-aj-fechar>Depois</button></div>
      </section>
      <div class="aj-botoes aj-rodape"><button type="button" class="btn" data-aj-fechar>Fechar</button></div>
    </div>
  </div>

  <div class="aj-modal" id="ajRegraModal" hidden>
    <form id="ajRegraForm" class="glass aj-janela aj-form">
      <h3>Regra</h3>
      <input type="hidden" name="id">
      <label class="aj-campo">Nome<input name="nome" required maxlength="60" placeholder="Portão com a casa vazia"></label>
      <label class="aj-check"><input type="checkbox" name="ligada" checked> Regra ligada</label>
      <p class="aj-rotulo">Quando acontecer</p>
      <div class="aj-checks" id="ajRegraTipos"></div>
      <p class="aj-rotulo">Em quais câmeras <span class="aj-mudo">(nenhuma marcada = qualquer uma)</span></p>
      <div class="aj-checks" id="ajRegraCams"></div>
      <div id="ajRegraZonasBloco">
        <p class="aj-rotulo">Em quais zonas <span class="aj-mudo">(nenhuma marcada = qualquer uma)</span></p>
        <div class="aj-checks" id="ajRegraZonas"></div>
      </div>
      <div class="aj-linha">
        <label class="aj-campo">Das <input name="de" type="time"></label>
        <label class="aj-campo">até <input name="ate" type="time"></label>
        <label class="aj-campo">Casa
          <select name="casa"><option value="tanto">tanto faz</option><option value="vazia">vazia</option><option value="ocupada">com gente</option></select></label>
      </div>
      <p class="aj-ajuda">Horário em branco = o dia todo. “22:00 até 06:00” atravessa a madrugada.</p>
      <label class="aj-campo">Mandar para
        <select name="destino"><option value="aviso">aviso no celular</option><option value="painel">painel, sem tocar</option><option value="registro">só registro</option></select></label>
      <div id="ajRegraCanaisBloco">
        <p class="aj-rotulo">Por onde avisar</p>
        <div class="aj-checks">
          <label class="aj-check"><input type="checkbox" name="canal" value="push"> App do painel (push)</label>
          <label class="aj-check"><input type="checkbox" name="canal" value="telegram"> Telegram</label>
          <label class="aj-check"><input type="checkbox" name="canal" value="email"> E-mail</label>
        </div>
        <p id="ajRegraCanaisDica" class="aj-ajuda" hidden></p>
      </div>
      <div class="aj-botoes">
        <button type="submit" class="btn btn-lamp">Salvar</button>
        <button type="button" class="btn" data-aj-fechar>Cancelar</button>
        <button type="button" class="btn btn-quiet" id="ajRegraExcluir" hidden>Excluir</button>
      </div>
    </form>
  </div>

  <div class="aj-modal" id="ajPessoaModal" hidden>
    <form id="ajPessoaForm" class="glass aj-janela aj-form">
      <h3>Morador</h3>
      <input type="hidden" name="id">
      <label class="aj-campo">Nome<input name="name" required></label>
      <label class="aj-campo">Aparelhos (MAC, um por linha)<textarea name="macs" rows="3" spellcheck="false" placeholder="aa:bb:cc:dd:ee:ff"></textarea></label>
      <button type="button" class="btn" id="ajEsteAparelho">📱 É este aparelho</button>
      <p class="aj-ajuda">Toque aqui <b>no celular da pessoa, no Wi-Fi de casa</b>: o PC descobre o aparelho pelo endereço de quem pediu. Pela internet isso não funciona. Celular moderno usa <b>endereço privado por rede</b> — o que aparece aqui vale para o seu Wi-Fi.</p>
      <div id="ajEsteOut" class="aj-ajuda"></div>
      <div id="ajMacs" class="aj-chips"></div>
      <div class="aj-botoes">
        <button type="submit" class="btn btn-lamp">Salvar</button>
        <button type="button" class="btn" data-aj-fechar>Cancelar</button>
        <button type="button" class="btn btn-quiet" id="ajPessoaExcluir" hidden>Excluir</button>
      </div>
    </form>
  </div>

  <div class="aj-modal" id="ajZonaModal" hidden>
    <div class="glass aj-janela aj-janela-larga">
      <h3>Zonas de alerta · <span id="ajZonaCam"></span></h3>
      <p class="aj-ajuda">Toque para marcar os cantos da área e feche com <b>Concluir zona</b>. Só quem <b>pisa dentro</b> de uma zona gera alerta — sem zona nenhuma, a câmera inteira conta. Cantos perto da borda grudam nela.</p>
      <div class="aj-zona-palco">
        <img id="ajZonaImg" alt="">
        <div id="ajZonaSemFoto" class="aj-zona-sem" hidden>Sem imagem desta câmera agora. Dá para desenhar assim mesmo.</div>
        <canvas id="ajZonaCanvas"></canvas>
      </div>
      <div class="aj-linha">
        <input id="ajZonaNome" placeholder="Nome da zona (ex.: Portão 2)" class="aj-cresce">
        <button type="button" class="btn btn-lamp" id="ajZonaConcluir">Concluir zona</button>
        <button type="button" class="btn" id="ajZonaDesfazer">Desfazer</button>
      </div>
      <div id="ajZonaLista" class="aj-chips"></div>
      <div id="ajZonaOut" class="aj-ajuda"></div>
      <div class="aj-botoes">
        <button type="button" class="btn" id="ajZonaTestar">Testar agora</button>
        <button type="button" class="btn btn-lamp" id="ajZonaSalvar">Salvar zonas</button>
        <button type="button" class="btn" data-aj-fechar>Fechar</button>
      </div>
    </div>
  </div>`;
  document.body.append(janelas);
  ligar();
}

// =============================================================================
//  DESENHO
// =============================================================================
function render() {
  if (!st) return;
  renderCameras();
  renderPessoas();
  renderAvisos();
  renderRegras();
  renderTelegram();
  renderEmail();
  renderIa();
  renderGravacao();
  renderDeteccao();
  renderTriagem();
  renderAcesso();
  renderLogs();
}

// ---- cameras ----------------------------------------------------------------
// Foto do cartao: a URL so muda a cada 30 s, senao cada atualizacao (5 s)
// acordaria o RTSP de todas as cameras.
const fotos = new Map();
async function urlFoto(cam) {
  const f = fotos.get(cam.id);
  if (f && Date.now() - f.em < 30000) return f.url;
  const url = `${await ctx.mediaUrl(`cameras/${encodeURIComponent(cam.id)}/snapshot?stream=1`)}&_=${Date.now()}`;
  fotos.set(cam.id, { url, em: Date.now() });
  return url;
}

let camsHtml = '';
async function renderCameras() {
  const cams = st.config.cameras || [];
  const priv = new Set(st.privacidade || []);
  const html = cams.map(cam => {
    const gravando = !!(st.cameras || {})[cam.id];
    const rs = (st.recordings || {})[cam.id] || {};
    const semSinal = st.saude && st.saude.cameras && st.saude.cameras[cam.id] && st.saude.cameras[cam.id].semSinalDesde;
    const estado = priv.has(cam.id) ? ['privada', 'em privacidade (tem morador em casa)']
      : semSinal ? ['fora', `sem sinal desde ${hora(semSinal)}`]
      : !st.recording ? ['apagado', 'gravação parada']
      : gravando ? ['ok', 'gravando'] : ['fora', 'conectando…'];
    return `<article class="glass aj-cam" data-cam="${h(cam.id)}">
      <div class="aj-cam-foto ${priv.has(cam.id) ? 'privada' : ''}">${priv.has(cam.id) ? '' : `<img data-foto="${h(cam.id)}" alt="" hidden>`}</div>
      <div class="aj-cam-corpo">
        <div class="aj-cam-nome"><span class="aj-ponto ${estado[0]}"></span>${h(cam.name)}</div>
        <div class="aj-cam-estado">${h(estado[1])}</div>
        <div class="aj-cam-meta">${estadoDeteccao(cam)}</div>
        <details class="aj-cam-mais"><summary>Detalhes</summary>
          <div class="aj-cam-meta">${h(cam.ip)}${cam.mac ? ' · ' + h(cam.mac) : ''} · ${h(cam.model)}</div>
          <div class="aj-cam-meta">${rs.count || 0} arquivos · ${bytes(rs.bytes)} · último ${ha(rs.latest)}</div>
        </details>
        <div class="aj-botoes">
          <button type="button" class="btn" data-aj-editar="${h(cam.id)}">Editar</button>
          <button type="button" class="btn" data-aj-zonas="${h(cam.id)}">Zonas</button>
        </div>
      </div>
    </article>`;
  }).join('') || '<p class="aj-ajuda">Nenhuma câmera ainda. Toque em "Adicionar câmera": ela é achada sozinha na rede.</p>';
  // so reescreve quando algo mudou (a foto nao pisca a cada 5 s)
  if (html !== camsHtml) {
    camsHtml = html;
    $('#ajCams').innerHTML = html;
  }
  for (const img of $$('#ajCams img[data-foto]')) {
    const cam = cams.find(c => c.id === img.dataset.foto);
    if (!cam) continue;
    // so aparece quando carregou: camera fora do ar fica com o marcador, sem o
    // icone de imagem quebrada
    img.onload = () => { img.hidden = false; };
    img.onerror = () => { img.hidden = true; };
    urlFoto(cam).then(u => { if (img.getAttribute('src') !== u) img.src = u; }).catch(() => {});
  }
}

// Uma linha dizendo o que a deteccao esta fazendo: sem isto, "liguei os alertas
// e nao chega nada" nao tem como ser diagnosticado da tela.
function estadoDeteccao(cam) {
  if (cam.detect === 'off') return '🔕 detecção desligada';
  const d = st.detect && st.detect.cameras && st.detect.cameras[cam.id];
  const partes = [];
  if (!d) partes.push((st.privacidade || []).includes(cam.id) ? '🔒 detecção parada' : '⏳ detecção subindo');
  else {
    partes.push(`${d.conectado ? '🟢' : '🔴'} ${d.modo === 'alarm' ? 'alarme da câmera' : 'olhando o vídeo'}`);
    partes.push(d.ultimo ? `pessoa vista ${ha(d.ultimo)}` : 'ninguém visto ainda');
  }
  const zonas = cam.zones || [];
  if (!zonas.length) partes.push('<b>sem zona</b> (o quadro inteiro alerta)');
  else {
    const pequenas = zonas.filter(z => areaZona(z) < 0.03).map(z => z.name);
    partes.push(`${zonas.length} zona${zonas.length > 1 ? 's' : ''}: ${zonas.map(z => h(z.name)).join(', ')}`);
    if (pequenas.length) partes.push(`<b class="aj-aviso">zona pequena demais (${pequenas.map(h).join(', ')}) — redesenhe</b>`);
  }
  if (cam.notify === false) partes.push('🔕 só registra');
  else if (cam.notifyWhen === 'empty') partes.push('🏠 avisa só com a casa vazia');
  if (cam.privacy) partes.push('🔒 privacidade');
  if (d && d.erro) partes.push(`<span class="aj-mudo">${h(d.erro)}</span>`);
  return partes.join(' · ');
}
function areaZona(z) {
  const pts = z.points || [];
  if (pts.length < 3) return 0;
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  return (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys));
}

// ---- moradores --------------------------------------------------------------
function renderPessoas() {
  const pr = st.presence || { pessoas: [] };
  $('#ajPessoas').innerHTML = pr.pessoas.length ? pr.pessoas.map(p => `
    <button type="button" class="aj-pessoa" data-aj-pessoa="${h(p.id)}">
      <span class="aj-ponto ${p.emCasa ? 'ok' : 'apagado'}"></span>
      <span class="aj-pessoa-nome">${h(p.name)}</span>
      <span class="aj-mudo">${p.emCasa ? 'em casa desde ' + hora(p.desde) : p.visto ? 'visto ' + ha(p.visto) : 'nunca visto'}
        · ${(p.macs || []).length} aparelho${(p.macs || []).length === 1 ? '' : 's'}</span>
    </button>`).join('')
    : '<p class="aj-ajuda">Ninguém cadastrado. Adicione um morador e escolha o celular dele na lista de aparelhos vistos.</p>';
  $('#ajPresenca').textContent = (pr.erro ? `Erro: ${pr.erro} · ` : '') +
    (pr.ultimaVarredura ? `Rede varrida ${ha(pr.ultimaVarredura)}.` : 'A rede ainda não foi varrida.');
}

// ---- avisos -----------------------------------------------------------------
function renderAvisos() {
  const insc = (st.push && st.push.inscritos) || [];
  $('#ajAparelhos').innerHTML = insc.length
    ? `<b>${insc.length} aparelho${insc.length > 1 ? 's' : ''} recebendo:</b> ` + insc.map(a => h(a.apelido)).join(', ')
    : 'Nenhum aparelho recebendo avisos ainda.';
  $('#ajPushTeste').disabled = !insc.length;
  const f = $('#ajNotify');
  if (editando(f)) return;
  const n = st.config.notify || {};
  for (const k of ['person', 'arrival', 'tamper', 'offline', 'disco', 'resumo']) f[k].checked = n[k] !== false;
  f.departure.checked = n.departure === true;
  f.resumoHora.value = n.resumoHora || '22:00';
  f.quietFrom.value = (n.quiet && n.quiet.from) || '';
  f.quietTo.value = (n.quiet && n.quiet.to) || '';
}

// ---- regras da casa -----------------------------------------------------------
const REGRA_TIPOS = [['person', 'Pessoa'], ['vehicle', 'Veículo'], ['animal', 'Animal'], ['arrival', 'Alguém chegou'],
  ['departure', 'Alguém saiu'], ['tamper', 'Câmera sem imagem'], ['offline', 'Câmera sem sinal'],
  ['portao', 'Portão aberto'], ['disco', 'Disco quase cheio']];
const REGRA_DESTINO = { aviso: '🔔 aviso no celular', painel: '📋 painel', registro: '🗄 só registro' };
function resumoRegra(r) {
  const nomes = Object.fromEntries(REGRA_TIPOS);
  const cams = Object.fromEntries((st.config.cameras || []).map(c => [c.id, c.name]));
  const partes = [r.tipos.map(t => nomes[t] || t).join(', ')];
  if (r.cameras.length) partes.push(r.cameras.map(c => cams[c] || c).join(', '));
  if (r.zonas.length) partes.push(r.zonas.join(', '));
  if (r.horario) partes.push(`${r.horario.de}–${r.horario.ate}`);
  if (r.casa !== 'tanto') partes.push(r.casa === 'vazia' ? 'casa vazia' : 'com gente em casa');
  return partes.join(' · ');
}
function renderRegras() {
  const regras = st.config.regras || [];
  $('#ajRegras').innerHTML = regras.length ? regras.map((r, i) => `
    <div class="aj-regra">
      <button type="button" class="aj-pessoa" data-aj-regra="${h(r.id)}">
        <span class="aj-ponto ${r.ligada ? 'ok' : 'apagado'}"></span>
        <span class="aj-pessoa-nome">${i + 1}. ${h(r.nome)}</span>
        <span class="aj-mudo">${h(resumoRegra(r))} → ${REGRA_DESTINO[r.destino] || h(r.destino)}${resumoCanais(r)}</span>
      </button>
      <button type="button" class="btn btn-quiet" data-aj-regra-sobe="${h(r.id)}" title="Subir (vale a primeira que casar)" aria-label="Subir a regra ${h(r.nome)}" ${i ? '' : 'disabled'}>↑</button>
    </div>`).join('')
    : '<p class="aj-ajuda">Nenhuma regra: tudo segue os interruptores acima.</p>';
}
const marcados = (sel) => $$(`${sel} input:checked`).map(i => i.value);
function abrirRegra(r) {
  const f = $('#ajRegraForm');
  f.reset();
  $('#ajRegraExcluir').hidden = !r;
  const caixa = (nome, valor, rotulo, on) =>
    `<label class="aj-check"><input type="checkbox" name="${nome}" value="${h(valor)}"${on ? ' checked' : ''}> ${h(rotulo)}</label>`;
  const cams = st.config.cameras || [];
  const zonas = [...new Set(cams.flatMap(c => (c.zones || []).map(z => z.name)).filter(Boolean))];
  $('#ajRegraTipos').innerHTML = REGRA_TIPOS.map(([t, n]) => caixa('tipo', t, n, r ? r.tipos.includes(t) : t === 'person')).join('');
  $('#ajRegraCams').innerHTML = cams.map(c => caixa('cam', c.id, c.name, !!r && r.cameras.includes(c.id))).join('');
  $('#ajRegraZonas').innerHTML = zonas.map(z => caixa('zona', z, z, !!r && r.zonas.includes(z))).join('');
  $('#ajRegraZonasBloco').hidden = !zonas.length;
  if (r) {
    f.id.value = r.id; f.nome.value = r.nome; f.ligada.checked = r.ligada;
    f.de.value = r.horario ? r.horario.de : ''; f.ate.value = r.horario ? r.horario.ate : '';
    f.casa.value = r.casa; f.destino.value = r.destino;
  }
  const canais = r && r.destino === 'aviso' && (r.canais || []).length ? r.canais : ['push'];
  for (const c of $$('#ajRegraCanaisBloco input[name=canal]')) c.checked = canais.includes(c.value);
  mostrarCanaisDaRegra();
  abreModal('#ajRegraModal');
}
// "+ Telegram", "(só e-mail)"... O push sozinho e o padrao e nao aparece.
function resumoCanais(r) {
  const c = r.destino === 'aviso' ? (r.canais || []) : [];
  const outros = [c.includes('telegram') && 'Telegram', c.includes('email') && 'e-mail'].filter(Boolean);
  if (!outros.length) return '';
  return c.includes('push') ? ' + ' + outros.join(' + ') : ` (só ${outros.join(' e ')})`;
}
// Os canais so fazem sentido quando o destino e "aviso".
function mostrarCanaisDaRegra() {
  const f = $('#ajRegraForm');
  $('#ajRegraCanaisBloco').hidden = f.destino.value !== 'aviso';
  const marcado = (c) => $(`#ajRegraCanaisBloco input[value=${c}]`).checked;
  const faltam = [];
  if (marcado('telegram') && !(st.config.telegram && st.config.telegram.temToken && st.config.telegram.chatId)) faltam.push('o bot do Telegram');
  if (marcado('email') && !emailPronto()) faltam.push('a conta de e-mail');
  const dica = $('#ajRegraCanaisDica');
  dica.textContent = faltam.length ? `Ainda falta configurar ${faltam.join(' e ')} (aqui em Avisos). Se nenhum canal marcado funcionar, a regra avisa pelo app.` : '';
  dica.hidden = !faltam.length;
}
const emailPronto = () => { const e = st.config.email || {}; return !!(e.host && e.usuario && e.temSenha && (e.para || []).length); };
async function salvarRegra(e) {
  e.preventDefault();
  const f = e.target;
  const tipos = marcados('#ajRegraTipos');
  if (!tipos.length) return ctx.toast('Marque pelo menos um tipo de alerta');
  if (!!f.de.value !== !!f.ate.value) return ctx.toast('Preencha os dois horários ou deixe os dois em branco');
  const canais = f.destino.value === 'aviso' ? marcados('#ajRegraCanaisBloco') : [];
  if (f.destino.value === 'aviso' && !canais.length) return ctx.toast('Marque por onde avisar');
  const nova = { id: f.id.value || undefined, nome: f.nome.value, ligada: f.ligada.checked, tipos, canais,
    cameras: marcados('#ajRegraCams'), zonas: marcados('#ajRegraZonas'),
    horario: f.de.value ? { de: f.de.value, ate: f.ate.value } : null,
    casa: f.casa.value, destino: f.destino.value };
  const regras = (st.config.regras || []).slice();
  const i = regras.findIndex(r => r.id === nova.id);
  if (i >= 0) regras[i] = nova; else regras.push(nova);
  $('#ajRegraModal').hidden = true;
  await salvar({ regras }, 'Regra salva');
}
async function excluirRegra() {
  if (!confirm('Excluir esta regra?')) return;
  const id = $('#ajRegraForm').id.value;
  $('#ajRegraModal').hidden = true;
  await salvar({ regras: (st.config.regras || []).filter(r => r.id !== id) }, 'Regra excluída');
}
async function subirRegra(id) {
  const regras = (st.config.regras || []).slice();
  const i = regras.findIndex(r => r.id === id);
  if (i < 1) return;
  [regras[i - 1], regras[i]] = [regras[i], regras[i - 1]];
  await salvar({ regras }, 'Ordem das regras salva');
}

// ---- Telegram -----------------------------------------------------------------
let tgConversas = [];   // o que o "Achar conversa" trouxe; some ao recarregar a aba
function renderTelegram() {
  const f = $('#ajTelegram');
  const t = st.config.telegram || {};
  const s = st.telegram || {};
  $('#ajTgStatus').textContent = !t.temToken ? 'Nenhum bot configurado.'
    : !t.chatId ? 'Token salvo. Falta escolher a conversa.'
      : 'Bot pronto' + (s.ultimoEnvio ? ` · último aviso ${ha(s.ultimoEnvio)}` : '') + (s.erro ? ` · último erro: ${s.erro}` : '');
  $('#ajTgRemover').hidden = !t.temToken;
  $('#ajTgAchar').disabled = !t.temToken;
  $('#ajTgTestar').disabled = !(t.temToken && t.chatId);
  if (editando(f)) return;
  f.token.placeholder = t.temToken ? '•••••••• (salvo; cole outro para trocar)' : '123456789:AA…';
  const opcoes = tgConversas.slice();
  if (t.chatId && !opcoes.some(c => c.id === t.chatId)) opcoes.unshift({ id: t.chatId, nome: `conversa ${t.chatId}`, tipo: '' });
  f.chatId.innerHTML = '<option value="">(nenhuma)</option>' + opcoes.map(c =>
    `<option value="${h(c.id)}">${h(c.nome)}${c.tipo ? ` (${h(c.tipo)})` : ''}</option>`).join('');
  f.chatId.value = t.chatId || '';
}

// ---- E-mail -------------------------------------------------------------------
// Mesmos valores de PROVEDORES em web/lib/email.js.
const PROVEDORES = { gmail: { host: 'smtp.gmail.com', porta: 465, seguranca: 'ssl' },
  outlook: { host: 'smtp-mail.outlook.com', porta: 587, seguranca: 'starttls' } };
function provedorDe(host) { return Object.keys(PROVEDORES).find(k => PROVEDORES[k].host === host) || (host ? 'outro' : 'gmail'); }
function aplicarProvedor(f) {
  const p = PROVEDORES[f.provedor.value];
  if (p) { f.host.value = p.host; f.porta.value = p.porta; f.seguranca.value = p.seguranca; }
  for (const k of ['host', 'porta', 'seguranca']) f[k].disabled = !!p;
}
function renderEmail() {
  const f = $('#ajEmail');
  const e = st.config.email || {};
  const s = st.email || {};
  const salvo = !!(e.host && e.usuario && e.temSenha);
  $('#ajEmStatus').textContent = !salvo ? 'Nenhuma conta configurada.'
    : `Avisos saem de ${e.de || e.usuario} para ${(e.para || []).join(', ')}` + (s.ultimoEnvio ? ` · último aviso ${ha(s.ultimoEnvio)}` : '')
      + (s.barrados ? ` · ${s.barrados} ficaram de fora pelo limite por hora` : '') + (s.erro ? ` · último erro: ${s.erro}` : '');
  $('#ajEmRemover').hidden = !salvo;
  $('#ajEmTestar').disabled = !emailPronto();
  if (editando(f)) return;
  f.provedor.value = provedorDe(e.host);
  f.host.value = e.host || ''; f.porta.value = e.porta || ''; f.seguranca.value = e.seguranca || 'ssl';
  aplicarProvedor(f);
  f.usuario.value = e.usuario || '';
  f.senha.value = '';
  f.senha.placeholder = e.temSenha ? '•••••••• (salva; digite outra para trocar)' : 'senha de app';
  f.para.value = (e.para || []).join(', ');
}

// ---- IA -----------------------------------------------------------------------
function renderIa() {
  const f = $('#ajIa');
  const ia = st.config.ia || {};
  const s = st.ia || {};
  $('#ajIaStatus').textContent = s.temChave
    ? `Chave salva: ${s.provedor === 'google' ? 'Google Gemini' : 'Anthropic'} · ${s.modelo} · ${s.ultimaHora} foto(s) na última hora` +
      (s.erro ? ` · último erro: ${s.erro}` : '')
    : 'Nenhuma chave salva.';
  $('#ajIaRemover').hidden = !ia.temChave;
  if (editando(f)) return;
  f.ligado.checked = !!ia.ligado;
  f.chave.placeholder = ia.temChave ? '•••••••• (salva; cole outra para trocar)' : 'AIza… ou sk-ant-…';
}

// ---- gravacao ---------------------------------------------------------------
function renderGravacao() {
  const rec = !!st.recording;
  $('#ajRecEstado').textContent = rec ? 'Gravando' : 'Parada';
  $('#ajRecEstado').className = 'aj-estado ' + (rec ? 'on' : 'off');
  $('#ajRecBotao').textContent = rec ? 'Parar a gravação' : 'Começar a gravar';
  $('#ajRecBotao').className = rec ? 'btn btn-quiet' : 'btn btn-lamp';
  let arquivos = 0, total = 0;
  Object.values(st.recordings || {}).forEach(x => { arquivos += x.count || 0; total += x.bytes || 0; });
  const d = st.disk, c = st.config;
  const numeros = [
    ['Gravações', bytes(total), `${arquivos} arquivos`],
    ['Guardando', `${c.retentionDays} dias`, c.minFreeGB ? `mínimo de ${c.minFreeGB} GB livres` : 'sem mínimo de espaço']
  ];
  if (d && d.total) {
    const apertado = c.minFreeGB > 0 && d.free < c.minFreeGB * 1.5e9;
    numeros.push([`Disco ${d.drive || ''}`, `${bytes(d.free)} livres`,
      apertado ? 'perto do mínimo: apagando as mais antigas' : `de ${bytes(d.total)}`, Math.round(d.used / d.total * 100), apertado]);
  }
  $('#ajNumeros').innerHTML = numeros.map(([r, v, s, barra, alerta]) => `
    <div class="glass aj-numero ${alerta ? 'alerta' : ''}"><span class="aj-rotulo">${h(r)}</span><b>${h(v)}</b><span class="aj-mudo">${h(s)}</span>
      ${barra != null ? `<i class="aj-barra"><i style="width:${barra}%"></i></i>` : ''}</div>`).join('');
  const f = $('#ajGravacao');
  if (editando(f)) return;
  f.retentionDays.value = c.retentionDays ?? '';
  f.minFreeGB.value = c.minFreeGB ?? '';
  f.segmentMin.value = c.segmentSeconds ? Math.round(c.segmentSeconds / 60) : '';
  f.outBase.value = c.outBase ?? '';
  f.ffmpeg.value = c.ffmpeg ?? '';
}

// ---- deteccao ---------------------------------------------------------------
function renderDeteccao() {
  const m = (st.detect && st.detect.modelo) || {};
  $('#ajModelo').innerHTML = m.ok
    ? `<span class="aj-ok">✓ Modelo pronto${m.carregado ? '' : ' (carrega no primeiro alerta)'}</span>`
    : `<span class="aj-aviso">⚠ ${h(m.motivo || 'modelo indisponível')}</span> — sem ele o alerta sai sem confirmar se é gente.`;
  const f = $('#ajDeteccao');
  if (editando(f)) return;
  const c = st.config;
  f.detectMinScore.value = c.detectMinScore ?? '';
  f.detectIntervalSec.value = c.detectIntervalSec ?? '';
  f.detectCooldownSec.value = Math.round((c.detectCooldownMs || 4000) / 1000);
  f.presenceIntervalSec.value = c.presenceIntervalSec ?? '';
  f.yoloModel.value = c.yoloModel ?? '';
  f.veiculo.checked = (c.detectClasses || []).includes('veiculo');
  f.animal.checked = (c.detectClasses || []).includes('animal');
}

// ---- triagem ----------------------------------------------------------------
const REGRA_NOME = { confianca: 'confiança baixa', longe: 'longe demais', passagem: 'passou reto', enxurrada: 'enxurrada', regra: 'regra da casa' };
function renderTriagem() {
  const t = st.triagem || {};
  const porRegra = Object.entries(t.porRegra || {}).sort((a, b) => b[1] - a[1]);
  $('#ajTriagemResumo').innerHTML = t.filtrados || t.alertas
    ? `Nas últimas 24 h: <b>${t.alertas || 0}</b> alerta(s) e <b>${t.filtrados || 0}</b> registro(s) filtrado(s)` +
      (porRegra.length ? ` (${porRegra.map(([r, n]) => `${h(REGRA_NOME[r] || r)}: ${n}`).join(', ')})` : '') + '.'
    : 'Nada registrado nas últimas 24 h.';
  const f = $('#ajTriagem');
  if (editando(f)) return;
  const c = (st.config && st.config.triagem) || {};
  f.ligada.checked = c.ligada !== false;
  f.minScore.value = Math.round((c.minScore ?? 0.75) * 100);
  f.minAltura.value = Math.round((c.minAltura ?? 0.12) * 100);
  f.minSegundos.value = c.minSegundos ?? 0;
  f.maxPorHora.value = c.maxPorHora ?? 12;
}

// ---- acesso -----------------------------------------------------------------
function hubUrl() { return String(st.config.hubUrl || 'https://cameras.exemplo.com.br').replace(/\/$/, ''); }
function renderAcesso() {
  const hub = st.config.hub;
  const url = hubUrl();
  $('#ajVinculo').innerHTML = hub && hub.casa
    ? `<p class="aj-rotulo">Vinculado à casa “${h(hub.casaNome || '?')}”</p>
       <p class="aj-ajuda">Quem é desta casa no hub entra com a conta Google, sem senha${hub.por ? ` · vinculado por ${h(hub.por)}` : ''}${hub.em ? ` em ${new Date(hub.em).toLocaleDateString('pt-BR')}` : ''}.</p>
       <div class="aj-botoes"><a class="btn btn-lamp" href="${h(url)}/casas#${h(hub.casa)}" target="_blank" rel="noopener">Convidar pessoas / quem tem acesso</a>
       <button type="button" class="btn btn-quiet" id="ajDesvincular">Desvincular</button></div>`
    : `<p class="aj-rotulo">Sem casa no hub</p>
       <p class="aj-ajuda">Para entrar de fora com a conta Google e convidar a casa: crie a casa no hub e toque em "Vincular o gravador a esta casa".</p>
       <div class="aj-botoes"><a class="btn btn-lamp" href="${h(url)}/casas" target="_blank" rel="noopener">Abrir o hub</a></div>`;
  $('#ajSenhaEstado').textContent = st.config.password
    ? 'Tem senha. Deixe em branco e salve para manter; para tirar, é pelo arquivo de configuração.'
    : 'Sem senha: qualquer um na rede de casa entra como dono. Pela internet, só com o Google.';
  renderQr(url, hub);
}
let qrPara = '';
async function renderQr(url, hub) {
  const alvo = hub && hub.casa ? `${url}/?casa=${encodeURIComponent(hub.casa)}` : `${url}/casas`;
  if (qrPara === alvo) return;
  qrPara = alvo;
  $('#ajQrLink').href = alvo;
  $('#ajQrLink').textContent = alvo.replace(/^https:\/\//, '');
  $('#ajQrTexto').textContent = hub && hub.casa
    ? `Aponte a câmera do celular: abre as câmeras de “${hub.casaNome || 'sua casa'}” depois de entrar com o Google. Quem não foi convidado não entra.`
    : 'Aponte a câmera do celular para abrir o hub: entre com o Google, crie a casa e vincule este gravador.';
  // biblioteca de QR (UMD) carregada so aqui, uma vez
  if (typeof window.qrcode !== 'function') {
    await new Promise((ok) => {
      const s = document.createElement('script');
      s.src = '/vendor/qrcode.js'; s.onload = ok; s.onerror = ok;
      document.head.append(s);
    });
  }
  if (typeof window.qrcode !== 'function') return;
  const q = window.qrcode(0, 'M');
  q.addData(alvo);
  q.make();
  $('#ajQr').innerHTML = q.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
}

function renderLogs() {
  $('#ajLogs').innerHTML = (st.logs || []).slice().reverse().map(l =>
    `<div><span class="aj-mudo">${new Date(l.t).toLocaleTimeString('pt-BR')}</span> <b>[${h(l.tag)}]</b> ${h(l.msg)}</div>`).join('')
    || '<p class="aj-ajuda">Nada registrado.</p>';
}

// =============================================================================
//  ACOES
// =============================================================================
async function salvar(body, msg) {
  try {
    await ctx.api('settings', { method: 'POST', body });
    ctx.toast(msg);
    await atualizar();
  } catch (ex) { ctx.toast(ex.message); }
}
const abreModal = (id) => { $(id).hidden = false; };
const fechaModal = (el) => { el.closest('.aj-modal').hidden = true; };

function ligar() {
  // atalhos das secoes: rola dentro da aba, sem mexer no # da pagina
  const cliques = (e) => {
    const ir = e.target.closest('[data-aj-ir]');
    if (ir) { e.preventDefault(); $(`#aj-${ir.dataset.ajIr}`).scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
    const fechar = e.target.closest('[data-aj-fechar]');
    if (fechar) { fechaModal(fechar); return; }
    if (e.target.classList.contains('aj-modal')) { e.target.hidden = true; return; }
    const ed = e.target.closest('[data-aj-editar]');
    if (ed) return abrirCamera(st.config.cameras.find(c => c.id === ed.dataset.ajEditar));
    const zn = e.target.closest('[data-aj-zonas]');
    if (zn) return abrirZonas(zn.dataset.ajZonas);
    const sobe = e.target.closest('[data-aj-regra-sobe]');
    if (sobe) return subirRegra(sobe.dataset.ajRegraSobe);
    const rg = e.target.closest('[data-aj-regra]');
    if (rg) return abrirRegra((st.config.regras || []).find(r => r.id === rg.dataset.ajRegra) || null);
    const ps = e.target.closest('[data-aj-pessoa]');
    if (ps) return abrirPessoa((st.presence.pessoas || []).find(p => p.id === ps.dataset.ajPessoa));
    if (e.target.id === 'ajDesvincular') return desvincular();
  };
  $('#viewAjustes').addEventListener('click', cliques);
  $('#ajJanelas').addEventListener('click', cliques);
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const aberto = $$('.aj-modal').find(m => !m.hidden);
    if (aberto) aberto.hidden = true;
  });

  // cameras
  $('#ajAddCam').addEventListener('click', abrirAssistente);
  $('#ajCamForm').model.addEventListener('change', () => { if (!$('#ajCamForm').id.value) sugereInversao(); });
  $('#ajCamForm').addEventListener('submit', salvarCamera);
  $('#ajCamExcluir').addEventListener('click', excluirCamera);
  $('#ajProbe').addEventListener('click', probe);

  // assistente
  $('#ajWizBuscar').addEventListener('click', wizBuscar);
  $('#ajWizManual').addEventListener('click', () => { $('#ajWizModal').hidden = true; abrirCamera(null); });
  $('#ajWizLista').addEventListener('click', wizEscolher);
  $('#ajWizForm').model.addEventListener('change', (e) => { $('#ajWizDica').innerHTML = DICA_SENHA[e.target.value]; });
  $('#ajWizForm').addEventListener('submit', wizTestar);
  $('#ajWizZona').addEventListener('click', async () => {
    $('#ajWizModal').hidden = true;
    await atualizar();
    if (wiz && wiz.idCriado) abrirZonas(wiz.idCriado);
  });
  $$('[data-aj-voltar]').forEach(b => b.addEventListener('click', () => wizPasso(1)));

  // moradores
  $('#ajAddPessoa').addEventListener('click', () => abrirPessoa(null));
  $('#ajScan').addEventListener('click', async (e) => {
    const b = e.currentTarget;
    b.disabled = true; b.textContent = 'Varrendo…';
    try { await ctx.api('presence/scan', { method: 'POST' }); await atualizar(); }
    catch (ex) { ctx.toast(ex.message); }
    finally { b.disabled = false; b.textContent = 'Varrer a rede agora'; }
  });
  $('#ajEsteAparelho').addEventListener('click', esteAparelho);
  $('#ajMacs').addEventListener('click', (e) => { if (e.target.dataset.mac) addMac(e.target.dataset.mac); });
  $('#ajPessoaForm').addEventListener('submit', salvarPessoa);
  $('#ajAddRegra').addEventListener('click', () => abrirRegra(null));
  $('#ajRegraForm').addEventListener('submit', salvarRegra);
  $('#ajRegraExcluir').addEventListener('click', excluirRegra);
  $('#ajPessoaExcluir').addEventListener('click', excluirPessoa);

  // avisos
  $('#ajNotify').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target;
    const quiet = f.quietFrom.value && f.quietTo.value ? { from: f.quietFrom.value, to: f.quietTo.value } : null;
    salvar({ notify: { person: f.person.checked, arrival: f.arrival.checked, departure: f.departure.checked,
      tamper: f.tamper.checked, offline: f.offline.checked, disco: f.disco.checked,
      resumo: f.resumo.checked, resumoHora: f.resumoHora.value || '22:00', quiet } }, 'Avisos salvos');
  });
  $('#ajPushTeste').addEventListener('click', async () => {
    try {
      const r = await ctx.api('push/test', { method: 'POST' });
      ctx.toast(`Enviado para ${r.enviados} aparelho(s)${r.removidos ? `, ${r.removidos} removido(s)` : ''}`);
    } catch (ex) { ctx.toast(ex.message); }
  });

  // Telegram
  $('#ajRegraForm').destino.addEventListener('change', mostrarCanaisDaRegra);
  $('#ajRegraCanaisBloco').addEventListener('change', mostrarCanaisDaRegra);
  $('#ajTelegram').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    await salvar({ telegram: { token: f.token.value, chatId: f.chatId.value } }, 'Telegram salvo');
    f.token.value = '';
  });
  $('#ajTgRemover').addEventListener('click', () => {
    if (confirm('Remover o bot do Telegram deste gravador?')) { tgConversas = []; salvar({ telegram: { removerToken: true } }, 'Bot removido'); }
  });
  $('#ajTgAchar').addEventListener('click', async () => {
    try {
      const r = await ctx.api('telegram/conversas');
      tgConversas = r.conversas || [];
      const f = $('#ajTelegram');
      const escolhida = f.chatId.value;
      f.chatId.innerHTML = '<option value="">(nenhuma)</option>' + tgConversas.map(c =>
        `<option value="${h(c.id)}">${h(c.nome)} (${h(c.tipo)})</option>`).join('');
      f.chatId.value = tgConversas.some(c => c.id === escolhida) ? escolhida : (tgConversas.length === 1 ? tgConversas[0].id : '');
      ctx.toast(tgConversas.length
        ? `@${r.bot.usuario}: ${tgConversas.length} conversa(s). Escolha e salve.`
        : `@${r.bot.usuario} ainda não recebeu mensagem. Mande /start para ele e tente de novo.`);
    } catch (ex) { ctx.toast(ex.message); }
  });
  $('#ajTgTestar').addEventListener('click', async () => {
    try { await ctx.api('telegram/testar', { method: 'POST' }); ctx.toast('Teste enviado pelo Telegram'); }
    catch (ex) { ctx.toast(ex.message); }
  });

  // E-mail
  $('#ajEmail').provedor.addEventListener('change', (e) => aplicarProvedor(e.target.form));
  $('#ajEmail').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const p = PROVEDORES[f.provedor.value] || { host: f.host.value, porta: +f.porta.value, seguranca: f.seguranca.value };
    await salvar({ email: Object.assign({}, p, { usuario: f.usuario.value, senha: f.senha.value,
      de: f.usuario.value.includes('@') ? f.usuario.value : '', para: f.para.value }) }, 'E-mail salvo');
    f.senha.value = '';
  });
  $('#ajEmRemover').addEventListener('click', () => {
    if (confirm('Remover a conta de e-mail deste gravador?')) salvar({ email: { remover: true } }, 'Conta removida');
  });
  $('#ajEmTestar').addEventListener('click', async () => {
    try { await ctx.api('email/testar', { method: 'POST' }); ctx.toast('Teste enviado por e-mail'); }
    catch (ex) { ctx.toast(ex.message); }
  });

  // IA
  $('#ajIa').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    await salvar({ ia: { ligado: f.ligado.checked, chave: f.chave.value } }, 'IA salva');
    f.chave.value = '';
  });
  $('#ajIaRemover').addEventListener('click', () => {
    if (confirm('Remover a chave da IA deste gravador?')) salvar({ ia: { ligado: false, removerChave: true } }, 'Chave removida');
  });
  $('#ajIaTestar').addEventListener('click', async () => {
    const out = $('#ajIaOut');
    out.textContent = 'Mandando a foto do último alerta…';
    try {
      const r = await ctx.api('ia/testar', { method: 'POST' });
      const foto = await ctx.mediaUrl(`events/${encodeURIComponent(r.snap)}/snap`);
      out.innerHTML = `<img class="aj-mini" src="${h(foto)}" alt=""> “${h(r.alerta)}” → <b>${h(r.descricao)}</b>`;
    } catch (ex) { out.textContent = ex.message; }
  });

  // gravacao
  $('#ajRecBotao').addEventListener('click', async () => {
    const parar = !!st.recording;
    if (parar && !confirm('Parar a gravação de todas as câmeras?')) return;
    try { await ctx.api(parar ? 'sync/stop' : 'sync/start', { method: 'POST' }); await atualizar(); }
    catch (ex) { ctx.toast(ex.message); }
  });
  $('#ajGravacao').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target;
    salvar({ retentionDays: +f.retentionDays.value, minFreeGB: +f.minFreeGB.value,
      segmentSeconds: (+f.segmentMin.value) * 60, outBase: f.outBase.value, ffmpeg: f.ffmpeg.value }, 'Gravação salva');
  });
  $('#ajLimpar').addEventListener('click', async () => {
    try {
      const r = await ctx.api('cleanup', { method: 'POST' });
      ctx.toast(`${r.removed} arquivo(s) apagado(s), ${bytes(r.freed)} livres a mais`);
      await atualizar();
    } catch (ex) { ctx.toast(ex.message); }
  });

  // deteccao
  $('#ajDeteccao').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target;
    salvar({ detectMinScore: +f.detectMinScore.value, detectIntervalSec: +f.detectIntervalSec.value,
      detectCooldownMs: (+f.detectCooldownSec.value) * 1000, presenceIntervalSec: +f.presenceIntervalSec.value,
      yoloModel: f.yoloModel.value,
      detectClasses: ['veiculo', 'animal'].filter(g => f[g].checked) }, 'Detecção salva');
  });

  $('#ajTriagem').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target;
    salvar({ triagem: { ligada: f.ligada.checked, minScore: (+f.minScore.value) / 100,
      minAltura: (+f.minAltura.value) / 100, minSegundos: +f.minSegundos.value,
      maxPorHora: +f.maxPorHora.value } }, 'Triagem salva');
  });

  // acesso
  $('#ajSenha').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    if (!f.password.value) return ctx.toast('Digite a senha nova.');
    if (!confirm('Trocar a senha do gravador? Quem entra por senha vai precisar da nova.')) return;
    await salvar({ password: f.password.value }, 'Senha trocada');
    f.password.value = '';
  });

  $('#ajSair').addEventListener('click', async () => {
    try { await ctx.api('logout', { method: 'POST' }); } catch (_) {}
    location.reload();
  });

  // zonas
  $('#ajZonaCanvas').addEventListener('click', (e) => {
    const r = e.target.getBoundingClientRect();
    emCurso.push([naBorda((e.clientX - r.left) / r.width), naBorda((e.clientY - r.top) / r.height)]);
    desenharZonas();
  });
  $('#ajZonaDesfazer').addEventListener('click', () => { emCurso.pop(); desenharZonas(); });
  $('#ajZonaConcluir').addEventListener('click', () => {
    if (emCurso.length < 3) return ctx.toast('Uma zona precisa de pelo menos 3 cantos.');
    zonas.push({ id: 'z' + (zonas.length + 1), name: $('#ajZonaNome').value.trim() || `zona ${zonas.length + 1}`, points: emCurso });
    emCurso = []; $('#ajZonaNome').value = '';
    desenharZonas();
  });
  $('#ajZonaLista').addEventListener('click', (e) => {
    const i = e.target.dataset.ajTirar;
    if (i != null) { zonas.splice(+i, 1); desenharZonas(); }
  });
  $('#ajZonaSalvar').addEventListener('click', async () => {
    try {
      await ctx.api(`cameras/${encodeURIComponent(zonaCam)}/zones`, { method: 'POST', body: { zones: zonas } });
      ctx.toast('Zonas salvas');
      $('#ajZonaModal').hidden = true;
      await atualizar();
    } catch (ex) { ctx.toast(ex.message); }
  });
  $('#ajZonaTestar').addEventListener('click', testarZona);
  window.addEventListener('resize', () => { if (!$('#ajZonaModal').hidden) desenharZonas(); });
}

// ---- camera: formulario -----------------------------------------------------
const INVERT_PADRAO = { xiongmai: true, yoosee: false };
function sugereInversao() {
  const f = $('#ajCamForm');
  f.invertPan.checked = f.invertTilt.checked = !!INVERT_PADRAO[f.model.value];
}
function abrirCamera(cam) {
  const f = $('#ajCamForm');
  f.reset();
  $('#ajCamTitulo').textContent = cam ? `Editar ${cam.name}` : 'Nova câmera';
  $('#ajCamExcluir').hidden = !cam;
  $('#ajProbe').hidden = !cam;
  $('#ajProbeOut').textContent = '';
  if (cam) {
    f.id.value = cam.id; f.name.value = cam.name; f.ip.value = cam.ip; f.user.value = cam.user || '';
    f.model.value = cam.model || 'xiongmai';
    f.recordStream.value = String(cam.recordStream ?? 1); f.liveStream.value = String(cam.liveStream ?? 1);
    f.invertPan.checked = !!cam.invertPan; f.invertTilt.checked = !!cam.invertTilt;
    f.detect.value = cam.detect || 'auto'; f.detectStream.value = String(cam.detectStream ?? 1);
    f.avisar.value = cam.notify === false ? 'never' : (cam.notifyWhen || 'always');
    f.privacy.checked = !!cam.privacy;
  } else { sugereInversao(); f.user.value = 'admin'; }
  abreModal('#ajCamModal');
}
async function salvarCamera(e) {
  e.preventDefault();
  const f = e.target;
  // senha de camera trocada pela internet: pede confirmacao (em casa, nao)
  if (f.pass.value && location.protocol === 'https:' &&
      !confirm('Você está fora de casa. Trocar a senha desta câmera pela internet?')) return;
  const atual = st.config.cameras.find(c => c.id === f.id.value) || {};
  const body = { id: f.id.value || undefined, name: f.name.value, ip: f.ip.value, model: f.model.value,
    user: f.user.value, pass: f.pass.value, recordStream: +f.recordStream.value, liveStream: +f.liveStream.value,
    invertPan: f.invertPan.checked, invertTilt: f.invertTilt.checked,
    detect: f.detect.value, detectStream: +f.detectStream.value,
    notify: f.avisar.value !== 'never', notifyWhen: f.avisar.value === 'empty' ? 'empty' : 'always',
    privacy: f.privacy.checked, mac: atual.mac || null,
    // as zonas sao salvas pelo editor delas; reenviar evita apagar
    zones: atual.zones || [] };
  try {
    await ctx.api('cameras', { method: 'POST', body });
    $('#ajCamModal').hidden = true;
    ctx.toast('Câmera salva');
    await atualizar();
  } catch (ex) { ctx.toast(ex.message); }
}
async function excluirCamera() {
  const id = $('#ajCamForm').id.value;
  if (!confirm('Remover esta câmera? As gravações dela continuam no disco.')) return;
  try {
    await ctx.api(`cameras/${encodeURIComponent(id)}`, { method: 'DELETE' });
    $('#ajCamModal').hidden = true;
    await atualizar();
  } catch (ex) { ctx.toast(ex.message); }
}
async function probe() {
  const out = $('#ajProbeOut');
  out.textContent = 'Perguntando à câmera…';
  try {
    const r = await ctx.api(`detect/probe/${encodeURIComponent($('#ajCamForm').id.value)}`);
    const achados = Object.entries(r.deteccoes || {});
    out.innerHTML = !r.alarme ? h(r.motivo || 'esta câmera não avisa sozinha')
      : achados.length ? achados.map(([k, v]) => `${h(k.replace('Detect.', ''))}: ${v && v.Enable ? '<span class="aj-ok">ligada</span>' : '<span class="aj-aviso">desligada</span>'}`).join('<br>')
      : 'Conectou, mas o firmware não mostra os blocos de detecção.';
  } catch (ex) { out.textContent = `Não consegui: ${ex.message}`; }
}

// ---- assistente: achar a camera sem saber o IP ------------------------------
let wiz = null;
const DICA_SENHA = {
  xiongmai: 'É a <b>senha do dispositivo</b> definida no app iCSee — não a da sua conta do app. O usuário quase sempre é <b>admin</b>.',
  yoosee: 'No app Yoosee, ative o modo <b>NVR</b> da câmera e defina uma senha: é essa. Usuário: <b>admin</b>.'
};
const MODELO = { xiongmai: 'Xiongmai / iCSee', yoosee: 'Yoosee' };
function wizPasso(n) {
  $$('#ajWizModal .aj-wiz').forEach(s => { s.hidden = Number(s.dataset.passo) !== n; });
  $$('#ajWizModal .aj-passos li').forEach(li => {
    const k = Number(li.dataset.passo);
    li.classList.toggle('ativo', k === n);
    li.classList.toggle('feito', k < n);
  });
}
function abrirAssistente() {
  wiz = null;
  $('#ajWizResultado').innerHTML = '';
  wizPasso(1);
  abreModal('#ajWizModal');
  wizBuscar();
}
let wizItens = [];
async function wizBuscar() {
  const lista = $('#ajWizLista');
  $('#ajWizBuscar').disabled = true;
  lista.innerHTML = '<p class="aj-ajuda">Procurando câmeras na rede de casa… leva uns 5 segundos.</p>';
  try {
    wizItens = (await ctx.api('discover')).itens || [];
    lista.innerHTML = wizItens.length ? wizItens.map((c, i) => `
      <button type="button" class="aj-wiz-item" data-wiz="${i}" ${c.jaCadastrada ? 'disabled' : ''}>
        <b>${h(c.ip)}</b>
        <span class="aj-mudo">${[c.modelo ? MODELO[c.modelo] : 'modelo desconhecido', c.mac, c.nome].filter(Boolean).map(h).join(' · ')}</span>
        <span class="aj-tag">${c.jaCadastrada ? `já é “${h(c.jaCadastrada.nome)}”` : 'nova'}</span>
      </button>`).join('')
      : '<p class="aj-ajuda">Nenhuma câmera respondeu. Confira se ela está ligada e no mesmo Wi-Fi do PC, espere um minuto e procure de novo.</p>';
  } catch (ex) {
    lista.innerHTML = `<p class="aj-ajuda">Não consegui procurar: ${h(ex.message)}</p>`;
  } finally { $('#ajWizBuscar').disabled = false; }
}
function wizEscolher(e) {
  const b = e.target.closest('[data-wiz]');
  if (!b || b.disabled) return;
  wiz = Object.assign({}, wizItens[Number(b.dataset.wiz)]);
  const f = $('#ajWizForm');
  f.reset();
  f.user.value = 'admin';
  f.model.value = wiz.modelo || 'xiongmai';
  $('#ajWizEscolhida').innerHTML = `📷 ${h(wiz.ip)}${wiz.mac ? ` <span class="aj-mudo">· ${h(wiz.mac)}</span>` : ''}`;
  $('#ajWizDica').innerHTML = DICA_SENHA[f.model.value];
  $('#ajWizResultado').innerHTML = '';
  wizPasso(2);
  f.name.focus();
}
// Testar antes de salvar: camera salva com a senha errada vira um cartao
// "sem sinal" sem explicacao. Uma tentativa por toque (alguns firmwares
// bloqueiam depois de varias senhas erradas seguidas).
async function wizTestar(e) {
  e.preventDefault();
  const f = e.target;
  const out = $('#ajWizResultado');
  $('#ajWizTestar').disabled = true;
  out.innerHTML = '<p class="aj-ajuda">Conectando na câmera…</p>';
  try {
    const r = await ctx.api('discover/test', { method: 'POST', body: { ip: wiz.ip, model: f.model.value, user: f.user.value, pass: f.pass.value } });
    if (!r.ok) { out.innerHTML = `<p class="aj-aviso">✕ ${h(r.erro || 'não funcionou')}</p>`; return; }
    out.innerHTML = `<p class="aj-ok">✓ Funcionou${r.info && r.info.hardware ? ` · ${h(r.info.hardware)}` : ''}</p>
      <img class="aj-wiz-foto" src="data:image/jpeg;base64,${r.foto}" alt="Imagem atual da câmera">
      <div class="aj-botoes"><button type="button" class="btn btn-lamp" id="ajWizSalvar">Salvar câmera</button></div>`;
    $('#ajWizSalvar').addEventListener('click', wizSalvar);
  } catch (ex) {
    out.innerHTML = `<p class="aj-aviso">✕ ${h(ex.message)}</p>`;
  } finally { $('#ajWizTestar').disabled = false; }
}
async function wizSalvar() {
  const f = $('#ajWizForm');
  const nome = f.name.value.trim() || wiz.ip;
  try {
    // SD para gravar e ver: HD de uma camera Wi-Fi come ~10 GB por dia
    const r = await ctx.api('cameras', { method: 'POST', body: { name: nome, ip: wiz.ip, mac: wiz.mac || null,
      model: f.model.value, user: f.user.value, pass: f.pass.value, recordStream: 1, liveStream: 1, detect: 'auto', notify: true } });
    wiz.idCriado = r.id;
    $('#ajWizPronto').textContent = `✓ “${nome}” adicionada`;
    wizPasso(3);
    atualizar();
  } catch (ex) { $('#ajWizResultado').insertAdjacentHTML('beforeend', `<p class="aj-aviso">✕ ${h(ex.message)}</p>`); }
}

// ---- moradores ----------------------------------------------------------------
async function abrirPessoa(p) {
  const f = $('#ajPessoaForm');
  f.reset();
  $('#ajPessoaExcluir').hidden = !p;
  if (p) { f.id.value = p.id; f.name.value = p.name; f.macs.value = (p.macs || []).join('\n'); }
  $('#ajEsteOut').textContent = '';
  $('#ajMacs').innerHTML = '<span class="aj-mudo">procurando aparelhos na rede…</span>';
  abreModal('#ajPessoaModal');
  // a lista de aparelhos sem dono nao vem no /api/state: e pedida so aqui
  let soltos = [];
  try { soltos = (await ctx.api('presence')).desconhecidos || []; } catch (_) {}
  $('#ajMacs').innerHTML = soltos.length
    ? '<span class="aj-mudo">Aparelhos vistos na rede (toque para adicionar):</span>' +
      soltos.map(d => `<button type="button" class="aj-chip" data-mac="${h(d.mac)}">${h(d.mac)} · ${h(d.ip)}</button>`).join('')
    : '<span class="aj-mudo">Nenhum aparelho sem dono na última varredura.</span>';
}
function addMac(mac) {
  const f = $('#ajPessoaForm');
  const atuais = f.macs.value.split('\n').map(s => s.trim()).filter(Boolean);
  if (!atuais.includes(mac)) atuais.push(mac);
  f.macs.value = atuais.join('\n');
}
async function esteAparelho(e) {
  const out = $('#ajEsteOut');
  e.currentTarget.disabled = true;
  out.textContent = 'Procurando este aparelho na rede…';
  try {
    const r = await ctx.api('presence/meu-aparelho', { method: 'POST', body: {} });
    addMac(r.mac);
    out.innerHTML = `<span class="aj-ok">Achei: ${h(r.mac)} (${h(r.ip)}) — agora salve.</span>`;
  } catch (ex) { out.innerHTML = `<span class="aj-aviso">${h(ex.message)}</span>`; }
  finally { $('#ajEsteAparelho').disabled = false; }
}
async function salvarPessoa(e) {
  e.preventDefault();
  const f = e.target;
  try {
    await ctx.api('people', { method: 'POST', body: { id: f.id.value || undefined, name: f.name.value,
      macs: f.macs.value.split('\n').map(s => s.trim()).filter(Boolean) } });
    $('#ajPessoaModal').hidden = true;
    await atualizar();
  } catch (ex) { ctx.toast(ex.message); }
}
async function excluirPessoa() {
  if (!confirm('Remover este morador?')) return;
  try {
    await ctx.api(`people/${encodeURIComponent($('#ajPessoaForm').id.value)}`, { method: 'DELETE' });
    $('#ajPessoaModal').hidden = true;
    await atualizar();
  } catch (ex) { ctx.toast(ex.message); }
}

async function desvincular() {
  if (!confirm('Desvincular este gravador da casa? Quem entra pelo Google perde o acesso até vincular de novo.')) return;
  try { await ctx.api('hub/vincular', { method: 'DELETE' }); ctx.toast('Gravador desvinculado'); await atualizar(); }
  catch (ex) { ctx.toast(ex.message); }
}

// ---- editor de zonas ----------------------------------------------------------
let zonaCam = null, zonas = [], emCurso = [], caixas = [];
// Canto perto da borda gruda NA borda: a pessoa mais perto da camera tem os pes
// no limite do quadro, e uma zona que para em 0,97 nao a pegaria -- sem aviso.
const GRUDA = 0.04;
const naBorda = (v) => v < GRUDA ? 0 : v > 1 - GRUDA ? 1 : v;
async function abrirZonas(camId) {
  zonaCam = camId;
  const cam = st.config.cameras.find(c => c.id === camId);
  zonas = JSON.parse(JSON.stringify(cam.zones || []));
  emCurso = []; caixas = [];
  $('#ajZonaCam').textContent = cam.name;
  $('#ajZonaOut').textContent = '';
  abreModal('#ajZonaModal');
  const img = $('#ajZonaImg');
  $('#ajZonaSemFoto').hidden = true;
  img.hidden = true;
  img.onload = () => { img.hidden = false; $('#ajZonaSemFoto').hidden = true; desenharZonas(); };
  img.onerror = () => { img.hidden = true; $('#ajZonaSemFoto').hidden = false; desenharZonas(); };
  try { img.src = `${await ctx.mediaUrl(`cameras/${encodeURIComponent(camId)}/snapshot?stream=${cam.detectStream ?? 1}`)}&_=${Date.now()}`; }
  catch (_) { img.onerror(); }
  desenharZonas();
}
function desenharZonas() {
  const cv = $('#ajZonaCanvas'), palco = $('.aj-zona-palco');
  cv.width = palco.clientWidth || 640;
  cv.height = palco.clientHeight || Math.round(cv.width * 9 / 16);
  const ctx2 = cv.getContext('2d');
  const W = cv.width, H = cv.height;
  ctx2.clearRect(0, 0, W, H);
  const pinta = (pts, cor, fecha) => {
    if (!pts.length) return;
    ctx2.beginPath();
    pts.forEach((p, i) => i ? ctx2.lineTo(p[0] * W, p[1] * H) : ctx2.moveTo(p[0] * W, p[1] * H));
    if (fecha) ctx2.closePath();
    ctx2.strokeStyle = cor; ctx2.lineWidth = 2; ctx2.stroke();
    if (fecha) { ctx2.fillStyle = cor.replace('rgb', 'rgba').replace(')', ',.2)'); ctx2.fill(); }
    pts.forEach(p => { ctx2.beginPath(); ctx2.arc(p[0] * W, p[1] * H, 4, 0, 7); ctx2.fillStyle = cor; ctx2.fill(); });
  };
  zonas.forEach(z => {
    pinta(z.points, 'rgb(243,165,59)', true);
    ctx2.fillStyle = '#fff'; ctx2.font = '600 14px system-ui';
    ctx2.fillText(z.name, z.points[0][0] * W + 6, z.points[0][1] * H - 6);
  });
  pinta(emCurso, 'rgb(236,236,234)', false);
  // "testar agora": caixa da pessoa + o pe, que e o que decide a zona
  caixas.forEach(b => {
    ctx2.strokeStyle = 'rgb(111,207,127)'; ctx2.lineWidth = 2;
    ctx2.strokeRect(b.x * W, b.y * H, b.w * W, b.h * H);
    ctx2.beginPath(); ctx2.arc((b.x + b.w / 2) * W, (b.y + b.h) * H, 5, 0, 7);
    ctx2.fillStyle = 'rgb(111,207,127)'; ctx2.fill();
  });
  $('#ajZonaLista').innerHTML = zonas.map((z, i) =>
    `<span class="aj-chip">${h(z.name)} <b data-aj-tirar="${i}" role="button" aria-label="Tirar ${h(z.name)}">✕</b></span>`).join('')
    || '<span class="aj-mudo">Sem zona: o quadro inteiro gera alerta.</span>';
}
async function testarZona(e) {
  const b = e.currentTarget;
  b.disabled = true;
  $('#ajZonaOut').textContent = 'Olhando a câmera agora…';
  try {
    const r = await ctx.api(`detect/test/${encodeURIComponent(zonaCam)}`, { method: 'POST' });
    caixas = (r.pessoas || []).map(p => p.box);
    $('#ajZonaImg').src = `${await ctx.mediaUrl(`cameras/${encodeURIComponent(zonaCam)}/snapshot?stream=1`)}&_=${Date.now()}`;
    const dentro = (r.pessoas || []).filter(p => p.zone).length;
    $('#ajZonaOut').textContent = !(r.pessoas || []).length ? 'Nenhuma pessoa no quadro agora.'
      : `${r.pessoas.length} pessoa(s) no quadro, ${zonas.length ? `${dentro} dentro de alguma zona` : 'sem zonas definidas'}.`;
    desenharZonas();
  } catch (ex) { $('#ajZonaOut').textContent = ex.message; }
  finally { b.disabled = false; }
}

// Prova descartável: sobe o Orca inteiro (laboratório de chat) nesta máquina e usa o Read aloud com a rede de verdade.
import { spawn, execFileSync } from 'node:child_process'
import { appendFileSync, chmodSync, copyFileSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const SAIDA = path.resolve(process.env.PROVA_SAIDA ?? 'prova/saida')
mkdirSync(SAIDA, { recursive: true })
const r = { plataforma: `${process.platform}-${process.arch}`, so: `${os.type()} ${os.release()}`, cpus: `${os.cpus().length}x ${os.cpus()[0]?.model}` }
const dorme = (ms) => new Promise((ok) => setTimeout(ok, ms))
const esperar = async (f, ms, passo = 50) => {
  const fim = Date.now() + ms
  for (;;) {
    const v = await Promise.resolve().then(f).catch(() => null)
    if (v) return v
    if (Date.now() > fim) return null
    await dorme(passo)
  }
}
const motores = () => {
  try {
    const lista = process.platform === 'win32'
      ? execFileSync('tasklist', ['/FI', 'IMAGENAME eq pocket-tts.exe', '/NH', '/FO', 'CSV']).toString()
      : execFileSync('pgrep', ['-x', 'pocket-tts']).toString()
    return lista.split('\n').filter((l) => /pocket-tts|^\d+/.test(l)).length
  } catch {
    return 0
  }
}
const acharMotor = () => {
  try {
    const raiz = path.join(os.homedir(), '.cache', 'orca-chat-lab'); const run = readdirSync(raiz).find((n) => n.startsWith('run-'))
    const pasta = path.join(raiz, run, 'profile', 'read-aloud-engine'); const hash = readdirSync(pasta).find((n) => n.length === 64)
    return path.join(pasta, hash, process.platform === 'win32' ? 'pocket-tts.exe' : 'pocket-tts')
  } catch { return null }
}
/** CDP puro: o connectOverCDP do Playwright pode travar num alvo interno do Electron. */
async function abrirPagina(cdpUrl) {
  const base = cdpUrl.replace(/\/$/, '')
  const alvo = await esperar(async () => (await (await fetch(`${base}/json`)).json()).find((x) => x.type === 'page' && /localhost|index\.html/.test(x.url)), 180_000, 500)
  if (!alvo) throw new Error('nenhuma página do app no CDP')
  const ws = new WebSocket(alvo.webSocketDebuggerUrl)
  await new Promise((ok, falha) => { ws.onopen = ok; ws.onerror = () => falha(new Error('WebSocket do CDP recusado')) })
  let id = 0
  const espera = new Map()
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data)
    if (m.id) { espera.get(m.id)?.(m); espera.delete(m.id) }
  }
  const manda = (method, params = {}, limite = 90_000) => new Promise((ok, falha) => {
    const n = ++id
    const relogio = setTimeout(() => { espera.delete(n); falha(new Error(`${method} sem resposta`)) }, limite)
    espera.set(n, (m) => { clearTimeout(relogio); m.error ? falha(new Error(m.error.message)) : ok(m.result) })
    ws.send(JSON.stringify({ id: n, method, params }))
  })
  return {
    url: alvo.url,
    async evaluate(f) {
      const { result, exceptionDetails } = await manda('Runtime.evaluate', { expression: `(${f})()`, awaitPromise: true, returnByValue: true, userGesture: true })
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
      return result.value
    },
    async screenshot(arquivo) {
      const { data } = await manda('Page.captureScreenshot', { format: 'png' }, 15_000)
      writeFileSync(arquivo, Buffer.from(data, 'base64'))
    }
  }
}
// Conta do Windows com letras que a tabela do sistema não tem: o perfil do laboratório nasce dentro dela.
const conta = process.env.PROVA_CONTA
const casa = conta ? { USERPROFILE: path.resolve('..', 'contas', conta), HOME: path.resolve('..', 'contas', conta) } : {}
if (conta) { mkdirSync(casa.HOME, { recursive: true }); r.conta = conta }
if (process.platform === 'win32') {
  try { r.tabela = /ACP\s+REG_SZ\s+(\d+)/.exec(execFileSync('reg', ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage', '/v', 'ACP']).toString())?.[1] } catch (e) { r.tabela = String(e).slice(0, 80) }
}
const salva = () => writeFileSync(path.join(SAIDA, 'resultado.json'), JSON.stringify(r, null, 1))

let log = ''
const app = spawn(process.execPath, ['tests/tools/native-chat-lab/launch/start-lab.mjs', '--scenario', 'ler', '--no-panel'], {
  detached: process.platform !== 'win32',
  stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ...casa, ORCA_BACKGROUND_LAUNCH: '1', LANG: 'en_US.UTF-8' }
})
for (const fluxo of [app.stdout, app.stderr]) fluxo.on('data', (b) => { log += b; process.stdout.write(b) })
// Sem isto, um app que morre cedo deixaria o roteiro esperando até o fim do prazo.
const morreu = new Promise((_, falha) => app.on('exit', (codigo, sinal) => falha(new Error(`o app saiu cedo: ${codigo ?? sinal}`))))
morreu.catch(() => {})
const ouMorreu = (promessa) => Promise.race([promessa, morreu])
const passo = (texto) => console.log(`[prova ${new Date().toISOString().slice(11, 19)}] ${texto}`)
try {
  const t0 = Date.now()
  const m = await ouMorreu(esperar(() => /ORCA_DEV_INSTANCE (\{.*\})/.exec(log), 8 * 60_000, 500))
  if (!m) throw new Error('o app não anunciou a porta')
  const { cdpUrl, runnerPid } = JSON.parse(m[1])
  r.app_subiu_s = Math.round((Date.now() - t0) / 1000)
  passo('porta anunciada')
  const pagina = await ouMorreu(abrirPagina(cdpUrl))
  passo('página ligada')
  r.visibilidade = await pagina.evaluate(() => document.visibilityState)
  const avisos = () => pagina.evaluate(() => [...document.querySelectorAll('[data-sonner-toast]')].map((x) => x.innerText.replace(/\s+/g, ' ')))
  const linhas = () => pagina.evaluate(() => document.querySelectorAll('[data-native-chat-reply-actions]').length)
  r.respostas = (await ouMorreu(esperar(linhas, 5 * 60_000, 500))) ?? 0
  passo(`respostas na tela: ${r.respostas}`)
  await dorme(1500)
  r.botoes = await pagina.evaluate(() => document.querySelectorAll('button[aria-label="Read aloud"]').length)
  salva()
  if (process.platform === 'win32' && process.arch === 'arm64') {
    r.ok = r.respostas > 0 && r.botoes === 0
  } else {
    await pagina.evaluate(() => {
      window.__som = []; window.__fechados = 0
      const inicio = AudioBufferSourceNode.prototype.start
      AudioBufferSourceNode.prototype.start = function (quando) {
        window.__som.push({ quando, dados: Array.from(this.buffer.getChannelData(0), (v) => Math.round(v * 32768)) })
        return inicio.call(this, quando)
      }
      const fecha = AudioContext.prototype.close
      AudioContext.prototype.close = function () { window.__fechados++; return fecha.call(this) }
    })
    const ler = () => pagina.evaluate(() => document.querySelector('[data-native-chat-reply-actions]').querySelector('button[aria-label="Read aloud"], button[aria-label="Stop reading"]').click())
    const limpa = () => pagina.evaluate(() => { window.__som = []; window.__fechados = 0 })
    // Primeiro uso: baixa da Kyutai e do Hugging Face de verdade.
    let t = Date.now()
    await ler()
    await esperar(async () => (await avisos()).length, 10_000)
    r.primeiroAviso = await avisos()
    const pronta = await esperar(async () => /ready|Failed|Couldn/.test((await avisos()).join()), 10 * 60_000, 300)
    r.baixou = { ok: Boolean(pronta), s: Math.round((Date.now() - t) / 1000), avisos: await avisos(), voz: await pagina.evaluate(async () => (await window.api.speech.getReadAloudVoices()).map((v) => [v.language, v.status])) }
    salva(); passo(`download: ${JSON.stringify(r.baixou)}`)
    for (const vez of ['primeira', 'segunda']) {
      await limpa(); t = Date.now(); await ler()
      const som = await esperar(() => pagina.evaluate(() => window.__som.length > 0), 30_000, 10)
      const leitura = { primeiro_som_ms: som ? Date.now() - t : null }
      // Quando o motor ficou desempacotado e conferido, contado do clique: separa isso da 1ª execução do programa.
      const motor = acharMotor(); if (motor) leitura.motor_pronto_ms = Math.round(statSync(motor).ctimeMs - t)
      leitura.terminou = Boolean(await esperar(() => pagina.evaluate(() => !document.querySelector('button[aria-label="Stop reading"]')), 60_000, 100))
      const blocos = await pagina.evaluate(() => window.__som)
      const amostras = blocos.flatMap((b) => b.dados)
      leitura.segundos = +(amostras.length / 24_000).toFixed(2)
      leitura.buracos = blocos.filter((b, i) => i && b.quando - blocos[i - 1].quando - blocos[i - 1].dados.length / 24_000 > 0.001).length
      leitura.volume = Math.round(Math.sqrt(amostras.reduce((s, v) => s + v * v, 0) / Math.max(1, amostras.length)))
      leitura.avisos = await avisos()
      const c = Buffer.alloc(44); const n = amostras.length * 2
      c.write('RIFF', 0); c.writeUInt32LE(36 + n, 4); c.write('WAVEfmt ', 8); c.writeUInt32LE(16, 16); c.writeUInt16LE(1, 20); c.writeUInt16LE(1, 22)
      c.writeUInt32LE(24_000, 24); c.writeUInt32LE(48_000, 28); c.writeUInt16LE(2, 32); c.writeUInt16LE(16, 34); c.write('data', 36); c.writeUInt32LE(n, 40)
      writeFileSync(path.join(SAIDA, `leitura-${vez}.wav`), Buffer.concat([c, Buffer.from(Int16Array.from(amostras).buffer)]))
      r[`leitura_${vez}`] = leitura; salva(); passo(`leitura ${vez}: ${JSON.stringify(leitura)}`)
    }
    // No macOS, a 1ª execução de um programa novo passa pela verificação do sistema: mede o mesmo motor, uma cópia e uma cópia de conteúdo novo.
    if (process.platform === 'darwin') {
      const cronometra = (p) => { const t0 = Date.now(); try { execFileSync(p, ['--help'], { stdio: 'ignore' }) } catch (e) { return `erro ${String(e.status ?? e.signal)} em ${Date.now() - t0}` } return Date.now() - t0 }
      const motor = acharMotor(); const copia = path.join(os.tmpdir(), 'motor-copia'); const nova = path.join(os.tmpdir(), 'motor-nova')
      copyFileSync(motor, copia); chmodSync(copia, 0o755); copyFileSync(motor, nova); appendFileSync(nova, 'x'); chmodSync(nova, 0o755)
      r.executar_ms = { ja_usado: cronometra(motor), copia_1a: cronometra(copia), copia_2a: cronometra(copia), conteudo_novo_1a: cronometra(nova), conteudo_novo_2a: cronometra(nova) }
      try { r.sistema = execFileSync('/bin/sh', ['-c', `log show --last 6m --style compact --predicate 'process == "syspolicyd" OR process == "XprotectService" OR process == "trustd"' 2>/dev/null | grep -iE "pocket|motor-|malware|scan" | cut -c1-230 | tail -25`]).toString().split('\n').filter(Boolean) } catch (e) { r.sistema = [String(e).slice(0, 120)] }
      salva(); passo(`1ª execução: ${JSON.stringify(r.executar_ms)}`)
    }
    // Quanto o motor leva por segundo de fala, com um texto maior.
    r.ritmo = await pagina.evaluate(async () => {
      let bytes = 0; let primeiro = 0; const t = performance.now()
      const fim = await window.api.speech.readAloud('en', 'The build is green and every test passes on this machine, so the change is ready for you to read. '.repeat(6), (s) => { primeiro ||= performance.now(); bytes += s.byteLength })
      return { fim, fala_s: +(bytes / 48_000).toFixed(1), razao: +((performance.now() - primeiro) / 1000 / (bytes / 48_000)).toFixed(2) }
    })
    salva()
    await limpa(); await ler(); await esperar(() => pagina.evaluate(() => window.__som.length > 3), 20_000)
    r.motoresLendo = motores(); t = Date.now(); await ler()
    r.parar = { silencio_ms: (await esperar(() => pagina.evaluate(() => window.__fechados > 0), 5000, 10)) && Date.now() - t, processo_ms: (await esperar(() => motores() === 0, 5000, 20)) && Date.now() - t }
    await limpa(); await ler(); await esperar(() => pagina.evaluate(() => window.__som.length > 3), 20_000)
    r.apagarLendo = await pagina.evaluate(async () => { const t = performance.now(); const fim = await window.api.speech.deleteModel('read-aloud-en-alba').then(() => 'ok', (e) => String(e)); return { fim, ms: Math.round(performance.now() - t), voz: (await window.api.speech.getReadAloudVoices()).map((v) => [v.language, v.status]) } })
    r.motoresNoFim = motores()
    r.ok = r.baixou.ok && r.leitura_primeira.terminou && r.leitura_segunda.segundos > 5 && r.leitura_segunda.buracos === 0 && r.leitura_segunda.volume > 200 && r.parar.silencio_ms !== null && r.apagarLendo.fim === 'ok' && r.motoresNoFim === 0
  }
  await pagina.screenshot(path.join(SAIDA, 'tela.png')).catch((e) => { r.foto = String(e).slice(0, 120) })
  try { process.kill(runnerPid, 'SIGTERM') } catch {}
} catch (e) {
  r.ok = false; r.erro = String(e?.stack ?? e).slice(0, 1500)
}
salva(); writeFileSync(path.join(SAIDA, 'app.log'), log)
console.log(JSON.stringify(r, null, 1))
if (!r.ok) console.log(log.slice(-6000))
await dorme(3000)
process.exit(r.ok ? 0 : 1)

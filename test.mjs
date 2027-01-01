// Tests the addon without any AI: node test.mjs
// Needs web/engine/crates/wasm/build.sh web, and for the terminal program
// cargo build --manifest-path web/engine/Cargo.toml -p rules-cli.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { createServer, request as httpRequest } from 'node:http'
import init, * as engine from './web/engine/crates/wasm/pkg/rules_wasm.js'
import { readyDecks } from './web/decks.js'
import { choiceOf, kindOf, Table } from './web/game.js'
import starter from './web/packs/starter.js'
import real from './web/packs/real.js'
import { connect, readArguments } from './agents.js'
import { AgentPlayer } from './player.js'
import { serve } from './server.js'

const path = name => new URL(name, import.meta.url)
await init({ module_or_path: await readFile(path('./web/engine/crates/wasm/pkg/rules_wasm_bg.wasm')) })

/** Reads a question like an agent does, and answers with `pick(numbers, prompt)`. */
const reader = pick => async ({ prompt }) => {
  const question = prompt.split('\nDecide: ')[1]
  assert(question, 'every prompt has a question')
  const numbers = [...question.matchAll(/^(\d+): (.+)$/gm)].map(m => Number(m[1]))
  assert(numbers.length, `no options in:\n${question}`)
  return JSON.stringify({ why: 'Because.', choose: pick(numbers, question), notes: 'I was here.' })
}

let games = 0
/** Two agents play a whole game. Returns the table and the questions they got. */
async function playGame(setup, ask, options = {}) {
  const questions = []
  const players = setup.seats.map(s => new AgentPlayer({
    deck: s.deck, ...options, ask: request => { questions.push(request); return ask(request) },
  }))
  const table = new Table(engine, { format: 'open', ...setup }, { delay: 0, stops: 'useful', autoPay: true, reasons: true }, () => {}, { ...players })
  await table.run()
  assert(table.state.view.result, 'the game ends')
  games++
  return { table, questions, players }
}

/** The first decks of a pack, cut in half, so that games end sooner. The engine has its cards then. */
const decks = async pack => (await readyDecks(pack, 'open')).slice(0, 5).map(({ list }) => {
  const deck = JSON.parse(engine.parseDeck(list))
  return { ...deck, main: deck.main.map(([name, n]) => [name, Math.ceil(n / 2)]) }
})
const seats = (...all) => all.map((deck, i) => ({ name: `AI ${i + 1}`, deck, bot: 'rules' }))

// Whole games, with every pack and several decks, and with several players.
let steps = 0
const anything = reader((numbers, question) => {
  // Games end sooner when everybody attacks.
  if (question.startsWith('Which creatures attack?')) return numbers
  return [numbers[(steps++ * 7) % numbers.length]]
})
const fetchNothing = globalThis.fetch
globalThis.fetch = async url => ({ ok: true, text: () => readFile(url, 'utf8') })
const sizes = []
for (const pack of [real, starter]) {
  const all = await decks(pack)
  for (const [i, deck] of all.entries()) {
    const { table, questions, players } = await playGame({ seed: 20 + i, seats: seats(deck, all[(i + 1) % all.length]) }, anything)
    assert(players.every(p => !p.failures), table.log.filter(l => l.includes('did not decide')).join('\n'))
    assert(questions.length > 10)
    assert(table.log.includes('AI 1 thinks: Because.'))
    for (const { prompt, instructions } of questions) {
      assert(!/undefined|\[object|NaN|\bnull\b/.test(prompt + instructions), prompt)
      sizes.push(prompt.length + instructions.length)
    }
    assert(questions.at(-1).prompt.includes('Your notes: I was here.'))
  }
  await playGame({ seed: 5, seats: seats(all[0], all[1], all[2]) }, anything)
}
globalThis.fetch = fetchNothing
const own = await decks(starter)

// The agent sees no hidden card: the names in its question are its own, or in the open.
{
  const [mine] = own
  const secret = { ...mine, main: [['Mountain', 20], ['Deny', 40]] }
  const { questions } = await playGame({ seed: 3, seats: seats(mine, secret) }, async request => {
    const [seat] = request.instructions.match(/Player \d/)
    if (seat === 'Player 1') assert(!request.prompt.includes('Deny') || /Graveyard: .*Deny|Player 2 (casts|discards) Deny/.test(request.prompt), request.prompt)
    return reader(numbers => [numbers[0]])(request)
  })
  assert(questions.length > 5)
}

// Face-down cards: only who may look at one gets told what it is.
{
  engine.useCards(JSON.stringify([
    { name: 'Mountain', types: ['land'], supertypes: ['basic'], subtypes: ['Mountain'], text: '' },
    { name: 'Lurking Ogre', cost: '{4}{R}', types: ['creature'], power: 5, toughness: 5, keywords: [{ morph: '{4}{R}' }], text: 'Morph {4}{R}.' },
  ]))
  const mine = { main: [['Mountain', 20], ['Lurking Ogre', 20]] }
  const nothing = { main: [['Mountain', 40]] }
  const prompts = { 1: [], 2: [] }
  await playGame({ seed: 3, seats: seats(mine, nothing) }, async request => {
    prompts[request.instructions.match(/Player (\d)/)[1]].push(request.prompt)
    return reader((numbers, question) => [Number(question.match(/^(\d+): (Play|Cast .* face down|Turn)/m)?.[1] ?? numbers[0])])(request)
  })
  const some = (seat, words) => prompts[seat].some(p => p.includes(words))
  assert(some(1, 'Cast Lurking Ogre') && some(1, ' (morph) face down for {3}'))
  assert(some(1, 'Face-down card') && some(1, 'You know what it is: Lurking Ogre {4}{R}: Morph {4}{R}.'))
  assert(some(2, 'Face-down card') && !some(2, 'You know what it is'))
  const secret = prompts[2].filter(p => p.includes('Lurking Ogre'))
  assert(secret.length < prompts[2].length, 'the opponent only sees it turned up')
  engine.useCards()
}

// Cards that an effect shows: the agent is not asked about them, but its next question holds them.
{
  engine.useCards(JSON.stringify([
    { name: 'Forest', types: ['land'], supertypes: ['basic'], subtypes: ['Forest'], abilities: [{ activated: { cost: ['tap'], do: { effects: [{ add_mana: { mana: ['{G}'] } }] } } }], text: 'Tap: add {G}.' },
    {
      name: 'Quick Glance', cost: '{G}', types: ['sorcery'], text: 'Look at the hand of target opponent.',
      spell: { effects: [{ look_at: { cards_in: { zone: 'hand', who: { target: 0 } } } }], targets: [{ what: { player: 'opponent' } }] },
    },
    { name: 'Shy Giant', cost: '{9}', types: ['creature'], power: 9, toughness: 8, text: 'It hides.' },
  ]))
  const mine = { main: [['Forest', 20], ['Quick Glance', 20]] }
  const shy = { main: [['Forest', 20], ['Shy Giant', 20]] }
  const prompts = { 1: [], 2: [] }
  let shown = 0
  const ask = async request => {
    prompts[request.instructions.match(/Player (\d)/)[1]].push(request.prompt)
    return reader((numbers, question) => [Number(question.match(/^(\d+): (Play|Cast)/m)?.[1] ?? numbers[0])])(request)
  }
  const players = [mine, shy].map(deck => new AgentPlayer({ deck, ask }))
  const watched = {
    choose(update) {
      if (kindOf(update.decision)[0] === 'look') shown++
      return players[0].choose(update)
    },
  }
  const table = new Table(engine, { format: 'open', seed: 3, seats: seats(mine, shy) }, { delay: 0 }, () => {}, { 0: watched, 1: players[1] })
  await table.run()
  const told = prompts[1].filter(p => p.includes('- Quick Glance shows you these cards.\n  In Player 2\'s hand:\n'))
  assert(shown > 2 && told.length === shown, `${told.length} of ${shown}`)
  assert(told.some(p => /\n    .*Shy Giant #\d+.*: \{9\}, creature, 9\/8 \[It hides\.\]/.test(p)), told[0])
  // Only then, and only to the player who looked.
  assert(prompts[1].some(p => !p.includes('Shy Giant')))
  assert(!prompts[2].some(p => p.includes('shows you these cards')))
  engine.useCards()
}

// Attackers can be named all at once: one question, not one for each.
{
  const [deck] = own
  let asked = 0
  let attacks = 0
  const { table } = await playGame({ seed: 4, seats: seats(deck, deck) }, reader((numbers, question) => {
    if (!question.startsWith('Which creatures attack?')) return [numbers.at(-1)]
    if (numbers.length < 2) return []
    asked++
    attacks += numbers.length
    return numbers
  }))
  assert(attacks > asked && asked > 0, `${attacks} attacks, ${asked} questions`)
  // Creatures that have to attack do so without a question.
  assert(table.log.filter(l => / attacks /.test(l)).length >= attacks)
}

// Useless answers: asked once more, then the bot decides, and after three times it stays that way.
for (const [answer, limit] of [['no idea', 6], ['{"choose": [9999]}', 6], ['{"choose": []}', 400], ['', 6]]) {
  const [deck] = own
  const { table, questions } = await playGame({ seed: 6, seats: seats(deck, deck) }, async () => answer)
  assert(questions.length <= 2 * limit, `${questions.length} questions`)
  assert(questions[1].prompt.includes('Your last answer was not usable'))
  assert(table.log.some(l => l.includes('the rules bot does')))
}
// Answers that are not quite as ordered.
for (const wrap of [a => `Let me think {hm}.\n\`\`\`json\n${a}\n\`\`\`\nGood luck!`, a => String(JSON.parse(a).choose[0]), a => a.replace(/\[(\d+)\]/, '"$1"')]) {
  const [deck] = own
  const { players } = await playGame({ seed: 7, seats: seats(deck, deck) }, async r => wrap(await anything(r)))
  assert(players.every(p => p.failures === 0))
}
// Failures of the connection, an agent that never answers, and the limit for one game.
for (const [ask, options, words] of [
  [async () => { throw new Error('no network') }, {}, 'no network'],
  [() => new Promise(() => {}), { timeout: 20 }, 'did not answer in 0.02 seconds'],
  [anything, { maxAsks: 4 }, 'answered 4 times'],
  [async () => { throw Object.assign(new Error('wrong key'), { final: true }) }, {}, 'It is not asked again'],
]) {
  const [deck] = own
  const { table, questions } = await playGame({ seed: 8, seats: seats(deck, deck) }, ask, options)
  assert(table.log.some(l => l.includes(words)), words)
  assert(questions.length <= 8)
}

// Every question that the engine can ask has a text, also in the middle of a spell.
{
  const seen = new Set()
  engine.useCards()
  const all = own
  for (let seed = 0; seed < 6; seed++) {
    const setup = { format: 'open', seed, seats: seats(all[seed % all.length], all[(seed + 1) % all.length]) }
    const table = new Table(engine, setup, { delay: 0 }, () => {}, Object.fromEntries([0, 1].map(seat => {
      const player = new AgentPlayer({ ask: anything, stops: 'possible' })
      return [seat, { choose(update) { seen.add(kindOf(update.decision)[0]); update.decision.options.map(choiceOf); return player.choose(update) } }]
    })))
    await table.run()
    assert(table.state.view.result)
  }
  for (const kind of ['mulligan', 'priority', 'choose_target', 'declare_attackers', 'declare_blockers']) assert(seen.has(kind), kind)
}

// Command lines.
assert.deepEqual(readArguments(['--level', 'quick', 'claude', '--model', 'x']), { level: 'quick', kind: 'claude', model: 'x' })
assert.deepEqual(readArguments(['--timeout', '5', 'command', 'my-agent', '--fast']), { level: 'normal', timeout: 5000, kind: 'command', line: 'my-agent --fast' })
for (const wrong of [[], ['nobody'], ['constructor'], ['--level', 'high', 'claude'], ['claude', '--model'], ['claude', '--sound', 'on'], ['--max-asks', 'x', 'claude']]) {
  assert.throws(() => readArguments(wrong), Error, wrong.join(' '))
}
await assert.rejects(connect({ kind: 'claude' }), /needs --model/)
await assert.rejects(connect({ kind: 'claude-code', model: 'x"; echo' }), /not a model name/)

// The services, against a server of our own that pretends to be them.
const question = { instructions: 'Play.', prompt: '\nDecide: x\n1: y', level: 'quick' }
{
  const got = []
  let status = 200
  const fake = createServer(async (request, response) => {
    let text = ''
    for await (const part of request) text += part
    got.push({ url: request.url, headers: request.headers, body: JSON.parse(text) })
    const reply = request.url.endsWith('/chat/completions')
      ? { choices: [{ message: { content: '{"choose": [1]}' } }] }
      : { id: 'msg_1', type: 'message', role: 'assistant', model: 'm', content: [{ type: 'text', text: '{"choose": [1]}' }], stop_reason: got.at(-1).body.system === 'Refuse.' ? 'refusal' : 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }
    response.writeHead(status, { 'content-type': 'application/json' })
      .end(JSON.stringify(status === 200 ? reply : { type: 'error', error: { type: 'authentication_error', message: 'bad key' } }))
  })
  await new Promise(done => fake.listen(0, '127.0.0.1', done))
  const url = `http://127.0.0.1:${fake.address().port}`

  process.env.AGENT_API_KEY = 'secret'
  const chat = await connect({ kind: 'chat', model: 'small', url: `${url}/v1` })
  assert.equal(await chat.ask(question), '{"choose": [1]}')
  assert.equal(got.at(-1).headers.authorization, 'Bearer secret')
  assert.equal(got.at(-1).body.model, 'small')
  assert.deepEqual(got.at(-1).body.messages.map(m => m.role), ['system', 'user'])
  status = 401
  await assert.rejects(chat.ask(question), e => e.final && /401/.test(e.message))

  if (existsSync(path('node_modules/@anthropic-ai/sdk'))) {
    Object.assign(process.env, { ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: 'secret' })
    const claude = await connect({ kind: 'claude', model: 'any' })
    await assert.rejects(claude.ask(question), e => e.final && /bad key/.test(e.message))
    status = 200
    assert.equal(await claude.ask(question), '{"choose": [1]}')
    const { body } = got.at(-1)
    assert.equal(body.system, 'Play.')
    assert.equal(body.output_config.effort, 'low')
    assert.equal(body.output_config.format.type, 'json_schema')
    await assert.rejects(claude.ask({ ...question, instructions: 'Refuse.' }), /refusal/)
  } else console.log('skipped: Claude, because "npm install" was not run')
  fake.close()

  const program = await connect({ kind: 'command', line: 'cat' })
  assert(/^Play\.[^]*1: y\n$/.test(await program.ask(question)))
  await assert.rejects((await connect({ kind: 'command', line: 'no-such-agent-here' })).ask(question), e => e.final)
}

// The server for the page: answers the page, and nobody else.
{
  const agent = await connect({ kind: 'stand-in' })
  const server = await serve(agent, { port: 0 })
  const { port } = server.address()
  const send = (options, text) => new Promise((done, fail) => {
    httpRequest({ host: '127.0.0.1', port, ...options }, async response => {
      let body = ''
      for await (const part of response) body += part
      done({ status: response.statusCode, body })
    }).on('error', fail).end(text)
  })
  const post = headers => send({ path: '/agent', method: 'POST', headers: { 'content-type': 'application/json', ...headers } }, JSON.stringify(question))
  assert.equal(JSON.parse((await send({ path: '/agent' })).body).agent, 'stand-in')
  assert.deepEqual(JSON.parse(JSON.parse((await post({ origin: `http://127.0.0.1:${port}` })).body).text).choose, [1])
  assert.equal((await post({ origin: 'https://example.com' })).status, 403)
  assert.equal((await post({ host: `example.com:${port}` })).status, 403)
  assert.equal((await post({ 'content-type': 'text/plain' })).status, 415)
  for (const [file, status] of [
    ['/web/', 200], ['/web/main.js', 200], ['/web/packs/index.js', 200], ['/start.js', 200], ['/web.js', 200],
    ['/web/engine/crates/wasm/pkg/rules_wasm_bg.wasm', 200], ['/web/engine/crates/cards/data/magic/cards.jsonl', 200],
    ['/', 302], ['/web/none.js', 404], ['/server.js', 404], ['/package.json', 404], ['/web/../package.json', 404],
    ['/web/%2e%2e/package.json', 404], ['/web/..%2fpackage.json', 404], ['/web/engine/Cargo.toml', 404],
    ['/.git/config', 404], ['/web/.git', 404], ['/web/.gitmodules', 404], ['/node_modules/x', 404],
  ]) assert.equal((await send({ path: file })).status, status, file)
  // The page starts with the agent in its menu.
  assert((await send({ path: '/web/' })).body.includes('src="../start.js"'))
  server.close()
}

// The terminal program starts cli.js and plays with it.
const program = ['release', 'debug'].map(p => path(`web/engine/target/${p}/rules-cli`)).find(p => existsSync(p))
if (program) {
  const play = (...args) => spawnSync(program.pathname, ['--seed', '9', '--b', `cmd:node ${path('cli.js').pathname} ${args.join(' ')}`], { encoding: 'utf8' })
  const good = play('--thoughts', 'stand-in')
  assert.equal(good.status, 0, good.stderr)
  assert(/Player \d wins/.test(good.stdout), good.stdout.slice(-500))
  assert(good.stderr.includes('stand-in: I am only a stand-in.'))
  const broken = play('command', 'false')
  assert(/Player \d wins/.test(broken.stdout), broken.stderr)
  assert(broken.stderr.includes('The built-in bot decides.'))
} else console.log('skipped: the terminal program, because it is not built')

sizes.sort((a, b) => a - b)
console.log(`ok: ${games} games, ${sizes.length} questions, ${sizes[sizes.length >> 1]} characters in the middle, ${sizes.at(-1)} at most`)
process.exit(0)

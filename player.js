// A seat at the table for an AI agent. It turns each decision into a text, asks
// the agent, and turns the answer back into the number of an option. It works in
// browsers and in Node, and does not know which agent answers.
import { autoChoice, kindOf } from './web/game.js'
import { describeShown, describeTable, isSeries, menu, playerName, question } from './describe.js'

/** What an answer looks like, for agents that can be held to a JSON schema. */
export const answerSchema = {
  type: 'object',
  properties: {
    why: { type: 'string', description: 'One or two short sentences' },
    choose: { type: 'array', items: { type: 'integer' }, description: 'Numbers from the list of options' },
    notes: { type: 'string', description: 'What to remember for later decisions' },
  },
  required: ['why', 'choose', 'notes'],
  additionalProperties: false,
}

/** The part of every request that stays the same during a game. */
export function instructions(seat, players, deck) {
  const list = deck && [...deck.commanders ?? [], ...deck.main.map(([name, n]) => `${n} ${name}`)].join(', ')
  return `You are ${playerName(seat)} in a game of a fantasy trading card game with ${players} players. Play to win.

A rules engine runs the game. Whenever you have to decide, you get everything you may see and a list of every legal option. The engine knows the rules, so each listed option is legal. The texts in [brackets] say what the cards do in this game. If you remember a card differently, trust the text.

How decisions work:
- A move is often several decisions in a row: first you cast a spell, then you are asked for its targets, and so on. Mana is paid for you. Only things that you can pay for are listed.
- You are asked in your two main phases, when attackers or blockers are declared, at the end of each opponent's turn, and when an opponent's spell or ability waits on the stack. At other times the engine passes for you.
- Passing in your first main phase goes on to combat, and passing in the second one ends your turn.
- Creatures that attack are tapped during the opponent's next turn, unless they have vigilance. Think about what can attack you then.
- Each object has a number like #12, because several can have the same name.
${list ? `\nYour deck at the start of the game: ${list}.\n` : ''}
You remember nothing between decisions except your notes. Use them for plans and for what you learned about the opponent.

Answer with one JSON object and nothing else:
{"why": "one or two short sentences", "choose": [number], "notes": "your notes from now on, replacing the old ones"}`
}

/** Finds the JSON object in an answer, also with other text around it. */
function parse(text) {
  const plain = text.trim()
  if (/^\d+$/.test(plain)) return { choose: [Number(plain)] }
  for (let from = plain.indexOf('{'); from >= 0; from = plain.indexOf('{', from + 1)) {
    for (let to = plain.lastIndexOf('}'); to > from; to = plain.lastIndexOf('}', to - 1)) {
      try {
        const found = JSON.parse(plain.slice(from, to + 1))
        if (found && 'choose' in found) return found
      } catch { /* try a shorter piece */ }
    }
  }
  throw new Error('it holds no JSON object with "choose"')
}

const same = (a, b) => JSON.stringify(a.choice) === JSON.stringify(b.choice)
const isDone = option => option.choice === 'done'
const short = (value, length) => (typeof value === 'string' ? value.trim().slice(0, length) : '')

export class AgentPlayer {
  /**
   * ask: async ({instructions, prompt, level, signal}) => the agent's answer as
   *   text. It may throw. If the error has `final`, asking again is no use.
   * deck: the player's own deck, so that the agent knows what it can draw.
   * level: "quick", "normal" or "careful", passed on to `ask`.
   * stops: when to ask, as in the game page: "useful", "possible" or "always".
   * maxAsks: after so many questions in a game, the agent is not asked any more.
   * timeout: how long one answer may take, in milliseconds.
   */
  constructor({ ask, deck, level = 'normal', stops = 'useful', maxAsks = 400, timeout = 120_000 }) {
    Object.assign(this, { ask, deck, level, stops, maxAsks, timeout })
    this.asked = 0
    this.failures = 0
    this.notes = ''
    this.events = []
    this.picks = []
    this.plan = null
  }

  /**
   * update: an update of a session (docs/SESSION.md of the engine) with a decision for this seat.
   * Resolves to {option, why, problem}. `option` is null if the agent gave no
   * useful answer; then somebody else has to decide, such as a built-in bot.
   * `why` is there if the agent was asked, `problem` if something went wrong.
   */
  async choose(update) {
    this.events.push(...update.events.map(e => e.text).filter(Boolean))
    const { options } = update.decision
    // Nothing to decide, so the agent is not asked. It gets the cards with its next question.
    if (kindOf(update.decision)[0] === 'look') this.events.push(describeShown(update))
    const clear = this.planned(update) ?? (options.length === 1 ? options[0] : autoChoice(update, { stops: this.stops, autoPay: 'always' }))
    if (clear) return { option: clear.index }
    const list = menu(update)
    if (list.length === 1) return { option: list[0].option.index }
    if (this.failures >= 3) return { option: null }
    if (this.asked >= this.maxAsks) {
      this.failures = Infinity
      return { option: null, problem: `the agent has answered ${this.maxAsks} times, which is the limit for one game` }
    }
    try {
      const answer = await this.decide(update, list)
      this.failures = 0
      return answer
    } catch (e) {
      this.failures = e.final ? Infinity : this.failures + 1
      const over = this.failures >= 3 ? ' It is not asked again in this game.' : ''
      return { option: null, problem: `${e.message}.${over}` }
    }
  }

  /** Asks, and once more if the answer makes no sense. */
  async decide(update, list) {
    const prompt = this.prompt(update, list)
    const { view } = update
    let complaint = ''
    for (;;) {
      this.asked++
      const text = await this.wait({
        instructions: instructions(view.viewer, view.players.length, this.deck),
        prompt: prompt + complaint,
        level: this.level,
      })
      try {
        return this.take(update, list, parse(text))
      } catch (e) {
        if (complaint) throw new Error(`the agent's answer is not usable: ${e.message}`)
        complaint = `\n\nYour last answer was not usable: ${e.message}. Answer again.`
      }
    }
  }

  /** Gives up when the answer takes too long, even if `ask` does not notice. */
  async wait(request) {
    const stop = this.running = new AbortController()
    let timer
    const late = new Promise((_, fail) => {
      timer = setTimeout(() => {
        fail(new Error(`the agent did not answer in ${this.timeout / 1000} seconds`))
        stop.abort()
      }, this.timeout)
    })
    try {
      return await Promise.race([this.ask({ ...request, signal: stop.signal }), late])
    } finally {
      clearTimeout(timer)
    }
  }

  /** Stops a question that is still running, when nobody waits for the answer any more. */
  close() {
    this.failures = Infinity
    this.running?.abort()
  }

  prompt(update, list) {
    const { view, decision } = update
    const lines = []
    // The opening hands are not worth a line per card.
    const start = this.events.findLastIndex(e => e.endsWith(' goes first'))
    for (const text of this.events.slice(start + 1).filter(e => view.turn > 0 || !e.endsWith(' draws a card')).slice(-80)) {
      const last = lines.at(-1)
      if (last?.text === text) last.times++
      else lines.push({ text, times: 1 })
    }
    const recent = this.picks.filter(p => p.turn === view.turn).slice(-6)
    const many = isSeries(decision)
    const done = list.some(o => isDone(o.option))
    return [
      lines.length ? `Since your last decision:\n${lines.map(l => `- ${l.text}${l.times > 1 ? ` (${l.times} times)` : ''}`).join('\n')}\n` : '',
      this.notes ? `Your notes: ${this.notes}\n` : '',
      recent.length ? `Your decisions this turn:\n${recent.map(p => `- ${p.text}${p.why ? ` (${p.why})` : ''}`).join('\n')}\n` : '',
      describeTable(update),
      '',
      `Decide: ${question(decision)}`,
      ...list.filter(o => !many || !isDone(o.option)).map(o => `${o.label}: ${o.text}`),
      many ? `You can choose several at once, in the order in which they should happen.${done ? ' Choose [] for none.' : ''}` : 'Choose exactly one.',
    ].filter((line, i) => line || i > 2).join('\n')
  }

  /** Checks an answer and remembers what comes with it. Throws if it makes no sense. */
  take(update, list, answer) {
    const { view, decision } = update
    const many = isSeries(decision)
    const numbers = [...new Set([answer.choose].flat().map(Number))]
    let picked = numbers.map(n => {
      const found = list.find(o => o.label === n)
      if (!found) throw new Error(`${JSON.stringify(n)} is not one of the options`)
      return found
    })
    if (!many) picked = picked.slice(0, 1)
    if (many && !picked.length) picked = list.filter(o => isDone(o.option))
    if (!picked.length) throw new Error('it chooses nothing')
    const [first, ...rest] = picked
    if (many && !isDone(first.option)) {
      this.plan = { left: rest.map(o => o.option), before: decision.options, where: this.where(update) }
    }
    const why = short(answer.why, 400)
    if (answer.notes !== undefined) this.notes = short(answer.notes, 2000)
    this.picks.push({ turn: view.turn, text: picked.map(o => o.text).join('; '), why })
    this.events = []
    return { option: first.option.index, why }
  }

  where({ view, decision }) {
    return `${view.turn} ${view.step} ${kindOf(decision)[0]}`
  }

  /** The next option of a list that the agent has already given. */
  planned(update) {
    const { plan } = this
    this.plan = null
    const { options } = update.decision
    if (!plan || plan.where !== this.where(update)) return
    // The same question can come up again for another reason. As long as it is
    // the same one, there are only fewer options than before.
    const rest = options.filter(o => !isDone(o))
    const before = plan.before.filter(o => !isDone(o))
    if (rest.length >= before.length || !rest.every(o => before.some(b => same(o, b)))) return
    while (plan.left.length) {
      const next = plan.left.shift()
      const option = rest.find(o => same(o, next))
      if (!option) continue
      this.plan = { ...plan, before: options }
      return option
    }
    return options.find(isDone)
  }
}

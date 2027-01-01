// Writes down what a player sees, for a language model to read. Pure text work:
// nothing here knows who reads it.
import { choiceOf, kindOf } from './web/game.js'

const words = s => s.replace(/_/g, ' ')
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`
export const playerName = seat => `Player ${seat + 1}`

const keyword = k => {
  if (typeof k === 'string') return words(k)
  const [name, value] = Object.entries(k)[0]
  return ['string', 'number'].includes(typeof value) ? `${words(name)} ${value}` : words(name)
}

/** Every card that the player can see, wherever it is. */
function visible(view) {
  return [...view.battlefield, ...view.hand, ...view.looking_at, ...view.exile, ...view.sideboard ?? [],
    ...view.players.flatMap(p => [...p.graveyard, ...p.command, ...p.companion ? [p.companion] : []])]
}

const size = c => (c.now.power === null ? '' : `${c.now.power}/${c.now.toughness}`)
const is = (c, type) => c.now.types.includes(type)

/** "legendary creature Goblin Warrior" */
const typeLine = c => [...c.now.supertypes, ...c.now.types, ...c.now.subtypes].join(' ')

/** A face-down card has no name. */
const nameOf = c => c.now.name || 'Face-down card'

/** What a card says. Some players know what a face-down card really is. */
const textOf = c => [c.text, c.known_as && `You know what it is: ${c.known_as}`].filter(Boolean).join(' ')

/** What is printed on a card, apart from its text. */
const printed = c => [c.mana_cost, typeLine(c), size(c)].filter(Boolean).join(', ')

/** "3 Forest, Grizzly Bears" */
function namesOf(cards) {
  const count = new Map()
  for (const c of cards) {
    const name = c.known_as ? `${nameOf(c)} [${textOf(c)}]` : nameOf(c)
    count.set(name, (count.get(name) ?? 0) + 1)
  }
  return [...count].map(([name, n]) => (n > 1 ? `${n} ${name}` : name)).join(', ')
}

class Table {
  constructor({ view }) {
    this.view = view
    this.cards = new Map(visible(view).map(c => [c.id, c]))
    /** Cards whose text is written already. Once is enough. */
    this.told = new Set()
  }

  name(id) {
    const c = this.cards.get(id)
    return c ? `${nameOf(c)} #${id}` : this.view.stack.find(i => i.id === id)?.name ?? `#${id}`
  }

  target(t) {
    return t.player === undefined ? this.name(t.object) : this.who(t.player)
  }

  who(seat) {
    return seat === this.view.viewer ? 'you' : playerName(seat)
  }

  /** The text of a card, the first time it comes up. */
  text(name, text) {
    if (!text || this.told.has(name + text)) return ''
    this.told.add(name + text)
    return ` [${text}]`
  }

  /** One row per card. Equal ones share a row, with all their numbers. */
  rows(cards, facts) {
    const same = new Map()
    for (const c of cards) {
      const key = `${nameOf(c)}: ${facts(c)} ${textOf(c)}`
      same.set(key, [...(same.get(key) ?? []), c])
    }
    return [...same.values()].map(all => {
      const name = nameOf(all[0])
      const count = all.length > 1 ? `${all.length} x ` : ''
      return `  ${count}${name} ${all.map(c => `#${c.id}`).join(' ')}: ${facts(all[0])}${this.text(name, textOf(all[0]))}`
    })
  }

  permanent(c) {
    const { view } = this
    const attack = view.combat.find(a => a.attacker === c.id)
    const facts = [
      [size(c), typeLine(c)].filter(Boolean).join(' '),
      ...c.now.keywords.map(keyword),
      c.token && 'token',
      c.commander && 'commander',
      c.tapped && 'tapped',
      c.sick && is(c, 'creature') && !c.now.keywords.includes('haste') && "can't attack or use {T} yet",
      ...Object.entries(c.counters).map(([kind, n]) => plural(n, `${kind} counter`)),
      c.damage && `${c.damage} damage on it`,
      c.attached_to !== null && `attached to ${this.name(c.attached_to)}`,
      c.owner !== c.now.controller && `owned by ${this.who(c.owner)}`,
      attack && `attacking ${this.target(attack.defender)}`,
      attack?.blockers.length > 0 && `blocked by ${attack.blockers.map(b => this.name(b)).join(', ')}`,
      attack?.blocked && !attack.blockers.length && 'blocked',
      ...view.combat.filter(a => a.blockers.includes(c.id)).map(a => `blocking ${this.name(a.attacker)}`),
    ]
    return facts.filter(Boolean).join(', ')
  }

  lands(cards) {
    const groups = new Map()
    for (const c of cards) groups.set(c.now.name, [...(groups.get(c.now.name) ?? []), c])
    return [...groups].map(([name, all]) => {
      const ready = all.filter(c => !c.tapped).length
      const basic = all[0].now.supertypes.includes('basic')
      return `${all.length} ${name} (${ready} untapped)${basic ? '' : this.text(name, all[0].text)}`
    }).join(', ')
  }

  player(p) {
    const { view } = this
    const mine = p.id === view.viewer
    const title = mine ? `YOU (${playerName(p.id)})` : `${playerName(p.id)}, your opponent`
    if (p.lost) return [`${title}: out of the game`]
    const mana = 'WUBRGC'.split('').map((s, i) => `{${s}}`.repeat(p.mana[i])).join('')
    const facts = [
      `${p.life} life`,
      `${plural(p.hand_size, 'card')} in hand`,
      `${p.library_size} in library`,
      p.poison && plural(p.poison, 'poison counter'),
      mana && `${mana} floating`,
      mine && view.active === p.id && (p.lands_played ? 'has played a land this turn' : 'has not played a land this turn'),
      ...view.players.flatMap(o => o.commanders).filter(c => c.damage[p.id] > 0)
        .map(c => `${c.damage[p.id]} combat damage from ${c.object === null ? 'a commander' : this.name(c.object)}`),
    ]
    const here = view.battlefield.filter(c => c.now.controller === p.id)
    const onlyLand = c => is(c, 'land') && !is(c, 'creature')
    const lands = here.filter(onlyLand)
    const others = here.filter(c => !onlyLand(c))
    const exile = view.exile.filter(c => c.owner === p.id)
    return [
      `${title}: ${facts.filter(Boolean).join(', ')}`,
      `  Lands: ${lands.length ? this.lands(lands) : 'none'}`,
      ...this.rows(others.filter(c => is(c, 'creature')), c => this.permanent(c)),
      ...this.rows(others.filter(c => !is(c, 'creature')), c => this.permanent(c)),
      ...(p.command.length ? ['  Command zone:', ...this.rows(p.command, printed).map(r => `  ${r}`)] : []),
      ...(p.companion ? ['  Companion, outside the game:', ...this.rows([p.companion], printed).map(r => `  ${r}`)] : []),
      ...(p.graveyard.length ? [`  Graveyard: ${namesOf(p.graveyard)}`] : []),
      ...(exile.length ? [`  Exile: ${namesOf(exile)}`] : []),
    ]
  }

  stack() {
    const items = [...this.view.stack].reverse().map(i => {
      const what = i.kind === 'spell' ? 'spell' : `${i.kind} ability`
      const targets = i.targets.length ? `, targeting ${i.targets.map(t => this.target(t)).join(', ')}` : ''
      const x = i.x ? `, X = ${i.x}` : ''
      return `  ${i.name}: ${what} of ${this.who(i.controller)}${targets}${x}${this.text(i.name, i.text)}`
    })
    return items.length ? ['Stack, the top one resolves first:', ...items] : []
  }

  /** A player whose decisions the viewer makes. */
  controlled(p) {
    const hand = this.view.looking_at.filter(c => c.zone === 'hand' && c.owner === p.id)
    return [
      `  You control ${playerName(p.id)} for now and make their decisions, with their cards and mana. Their hand:`,
      ...(hand.length ? this.rows(hand, printed).map(r => `  ${r}`) : ['    empty']),
    ]
  }

  announcing() {
    const a = this.view.announcing
    if (!a) return []
    const targets = a.targets.length ? `, so far targeting ${a.targets.map(t => this.target(t)).join(', ')}` : ''
    return [`${a.controller === this.view.viewer ? 'You are' : `${playerName(a.controller)} is`} ${a.triggered || !a.card ? 'using' : 'casting'} ${a.name}${targets}${this.text(a.name, a.text)}`]
  }
}

/** What the player sees, as lines of text. */
export function describeTable(update) {
  const { view } = update
  const t = new Table(update)
  const others = view.players.filter(p => p.id !== view.viewer)
  const when = view.turn === 0
    ? 'The game has not started yet.'
    : `Turn ${view.turn}, ${view.active === view.viewer ? 'your turn' : `the turn of ${playerName(view.active)}`}, step: ${words(view.step)}.`
  return [
    when,
    '',
    ...others.flatMap(p => [...t.player(p), '']),
    ...t.player(view.players[view.viewer]),
    '  Your hand:',
    ...(view.hand.length ? t.rows(view.hand, printed).map(r => `  ${r}`) : ['    empty']),
    ...others.filter(p => p.controlled_by === view.viewer).flatMap(p => t.controlled(p)),
    '',
    ...t.stack(),
    ...t.announcing(),
  ].join('\n').trimEnd()
}

/** The cards that an effect lets the player look at. Later updates do not hold them any more. */
export function describeShown(update) {
  const { view, decision } = update
  const t = new Table(update)
  const places = new Map()
  for (const c of view.looking_at) {
    const place = `In ${c.owner === view.viewer ? 'your' : `${playerName(c.owner)}'s`} ${words(c.zone)}`
    places.set(place, [...(places.get(place) ?? []), c])
  }
  return [decision.question, ...[...places].flatMap(([place, cards]) => [`  ${place}:`, ...t.rows(cards, printed).map(r => `  ${r}`)])].join('\n')
}

/** Id of the card an option is about. */
function objectOf([kind, value]) {
  if (['play_land', 'cast', 'object'].includes(kind)) return value
  if (kind === 'target') return value.object
  return value?.object
}

function passText({ view }) {
  const top = view.stack.at(-1)
  if (top) return `Pass, so that ${top.name} resolves`
  if (view.active !== view.viewer) return 'Pass'
  return { precombat_main: 'Pass and go to combat', postcombat_main: 'Pass and end your turn' }[view.step] ?? 'Pass'
}

/** An option as text, with what a player would look up before taking it. */
function optionText(update, option) {
  const { view, decision } = update
  const choice = choiceOf(option)
  const [kind, value] = choice
  if (kind === 'pass') return passText(update)
  if (kind === 'done') {
    return { declare_attackers: 'No more attackers', declare_blockers: 'No more blockers', form_bands: 'No more bands' }[kindOf(decision)[0]] ?? 'Take nothing more'
  }
  if (kind === 'target' && value.player === view.viewer) return `${option.text} (you)`
  if (kind === 'mode') return view.announcing?.body.modes[value]?.text || option.text
  const id = objectOf(choice)
  const way = view.casting.find(w => w.object === id && w.way === (kind === 'cast' ? 0 : value?.way))
  if (['cast', 'cast_as'].includes(kind) && way) return `${option.text}${way.face_down ? ' face down' : ''} for ${way.price || 'nothing'}`
  // Cards that the table above does not describe in full.
  const card = [...view.looking_at, ...view.exile, ...view.players.flatMap(p => p.graveyard)].find(c => c.id === id)
  if (!card) return option.text
  const text = card.now.supertypes.includes('basic') ? '' : textOf(card)
  return `${option.text}: ${[printed(card), text && `[${text}]`].filter(Boolean).join(' ')}`
}

/** Decisions that come one by one, where a player rather says everything at once. */
const series = ['declare_attackers', 'declare_blockers', 'discard', 'sacrifice', 'to_bottom', 'to_graveyard', 'order_top', 'pay_with']
export const isSeries = decision => series.includes(kindOf(decision)[0])

/** The engine asks for one card at a time, but the agent may name them all. */
export const question = decision => {
  const plain = simple[kindOf(decision)[0]]
  if (!plain) return decision.question
  return (decision.acts_for ?? null) === null ? plain : `For ${playerName(decision.acts_for)}: ${plain}`
}

const simple = {
  declare_attackers: 'Which creatures attack?',
  declare_blockers: 'Which creatures block?',
  to_bottom: 'Which of these cards go to the bottom of the library?',
  to_graveyard: 'Which of these cards go to the graveyard?',
}

/**
 * The options worth showing, each with the number that the player answers with:
 * [{label, text, option}]. Mana is left out, because the engine pays, and so are
 * second copies of a card in hand or library.
 */
export function menu(update) {
  const { view, decision } = update
  const [kind] = kindOf(decision)
  const hidden = new Map([...view.hand, ...view.looking_at].map(c => [c.id, `${c.zone} ${c.card}`]))
  const seen = new Set()
  const shown = decision.options.filter(option => {
    const choice = choiceOf(option)
    if (kind === 'priority' && choice[0] === 'tap_for_mana') return false
    const card = hidden.get(objectOf(choice))
    if (!card || isSeries(decision)) return true
    const key = JSON.stringify([choice[0], choice[1]?.way, choice[1]?.side, choice[1]?.ability, choice[1]?.action, card])
    return !seen.has(key) && seen.add(key)
  })
  // Numbers stand for themselves, so that nobody mixes up "3" and "the third".
  const numbers = shown.every(o => choiceOf(o)[0] === 'number')
  if (numbers) shown.sort((a, b) => a.choice.number - b.choice.number)
  // "Done" is no option in a series, where [] says the same. The others count from 1.
  else shown.sort((a, b) => (a.choice === 'done') - (b.choice === 'done'))
  return shown.map((option, i) => ({
    label: numbers ? option.choice.number : i + 1,
    text: optionText(update, option),
    option,
  }))
}

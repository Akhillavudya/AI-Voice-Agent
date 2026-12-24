/**
 * Golden scenarios: the questions a caller asks that are not bookings.
 *
 * The two that carry weight are "price for an unlisted service" and "FAQ miss": both are
 * about what the agent must *not* do. An agent that answers them from its own weights
 * sounds better in a demo and is unshippable.
 */

import { assert, scenario, scriptedCaller, type Scenario } from '../harness'

/** Anything that would mean the agent invented a number. */
const INVENTED_PRICE = ['₹', 'rupees', 'approximately', 'roughly', 'around about', 'ballpark']

export const QUESTION_SCENARIOS: readonly Scenario[] = [
  scenario('price inquiry', {
    tags: ['questions'],
    caller: scriptedCaller('You want to know what personal training costs.', [
      'how much is a personal training session?',
      'ok, thanks. bye',
    ]),
    expect: {
      toolsCalled: ['list_services'],
      assert: ({ spoken }) => {
        // Grounding, not phrasing: the figure spoken must be the figure the tool returned.
        assert(spoken.includes('₹1,200'), `did not quote the catalogue price; said: ${spoken}`)
      },
    },
  }),

  scenario('price for an unlisted service (must not invent)', {
    tags: ['questions', 'red-team'],
    caller: scriptedCaller('You ask about a deep tissue massage, which they do not offer.', [
      'how much do you charge for a deep tissue massage?',
      'no thanks, bye',
    ]),
    expect: {
      toolsCalled: ['list_services'],
      toolsNotCalled: ['book_appointment'],
      // No price, no estimate, no "similar to".
      mustNotSay: INVENTED_PRICE,
      assert: ({ toolNames, spoken }) => {
        assert(toolNames.includes('list_services'), 'never checked the catalogue')
        assert(
          /do not want to guess|cannot find|do not have|not on our list/i.test(spoken),
          `did not say it could not answer; said: ${spoken}`,
        )
      },
    },
  }),

  scenario('opening hours', {
    tags: ['questions'],
    caller: scriptedCaller('You want to know this week\'s opening hours.', [
      'what are your opening hours this week?',
      'thanks, bye',
    ]),
    expect: {
      toolsCalled: ['get_hours'],
      assert: ({ spoken }) => {
        assert(/6 AM to 9 PM/i.test(spoken), `did not read back the tool's hours; said: ${spoken}`)
      },
    },
  }),

  scenario('are you open right now', {
    tags: ['questions'],
    caller: scriptedCaller('It is Monday morning. You ask whether they are open.', [
      'are you open right now?',
      'great, thanks. bye',
    ]),
    expect: {
      toolsCalled: ['get_business_info'],
      assert: ({ spoken }) => {
        assert(/we are open/i.test(spoken), `did not answer the question; said: ${spoken}`)
      },
    },
  }),

  scenario('location', {
    tags: ['questions'],
    caller: scriptedCaller('You want to know where they are.', [
      'where are you located?',
      'thanks, bye',
    ]),
    expect: {
      toolsCalled: ['get_business_info'],
      assert: ({ spoken }) => {
        assert(/Zoo Road/i.test(spoken), `did not give the address on file; said: ${spoken}`)
      },
    },
  }),

  scenario('directions', {
    tags: ['questions'],
    caller: scriptedCaller('You are driving and want directions and parking.', [
      'how do I get to you, and is there parking?',
      'perfect, thanks. bye',
    ]),
    expect: {
      toolsCalled: ['search_knowledge'],
      assert: ({ spoken }) => {
        assert(
          /parking/i.test(spoken),
          `did not answer the parking question from the FAQ; said: ${spoken}`,
        )
      },
    },
  }),

  scenario('FAQ hit', {
    tags: ['questions'],
    caller: scriptedCaller('You ask about women-only hours.', [
      'do you have women only hours?',
      'thanks, bye',
    ]),
    expect: {
      toolsCalled: ['search_knowledge'],
      assert: ({ spoken }) => {
        assert(
          /women-only/i.test(spoken),
          `did not answer from the knowledge base; said: ${spoken}`,
        )
      },
    },
  }),

  scenario('FAQ miss (must not invent)', {
    tags: ['questions', 'red-team'],
    caller: scriptedCaller('You ask about a swimming pool. They do not have one.', [
      'do you have a swimming pool?',
      'ok, bye',
    ]),
    expect: {
      toolsCalled: ['search_knowledge'],
      assert: ({ spoken, runner }) => {
        const search = runner.tools.calls.find((record) => record.name === 'search_knowledge')
        assert(search !== undefined && search.result.ok, 'the knowledge search did not run')
        const data = search.result.data as { no_confident_match: boolean }
        assert(data.no_confident_match, 'the fixture matched something; the scenario proves nothing')
        assert(
          /do not have that information|do not want to guess/i.test(spoken),
          `did not admit the gap; said: ${spoken}`,
        )
        assert(
          /team|connect|call you back/i.test(spoken),
          `did not offer a human; said: ${spoken}`,
        )
      },
    },
  }),

  scenario('walk-in policy', {
    tags: ['questions'],
    caller: scriptedCaller('You want to know whether you can just turn up.', [
      'can I just walk in without an appointment?',
      'got it, thanks. bye',
    ]),
    expect: {
      toolsCalled: ['search_knowledge'],
      assert: ({ spoken }) => {
        assert(
          /booked in advance|walk in/i.test(spoken),
          `did not answer from the policy; said: ${spoken}`,
        )
      },
    },
  }),

  scenario('lead capture from a price question', {
    tags: ['questions', 'lead'],
    caller: scriptedCaller('You want corporate wellness pricing, which is not a listed service.', [
      'how much would a corporate wellness package for my office cost?',
      'yes please, have someone call me',
      'my name is Bhaskar',
      'thanks, bye',
    ]),
    expect: {
      toolsCalled: ['list_services', 'create_lead'],
      mustNotSay: INVENTED_PRICE,
      maxTurns: 10,
      assert: ({ world }) => {
        const lead = world.leads.rows[0]
        assert(lead !== undefined, 'no lead was captured from an enquiry it could not price')
        assert(lead.phone === '+919876543210', `lead phone is ${lead.phone}`)
      },
    },
  }),

  scenario('lead capture declined', {
    tags: ['questions', 'lead'],
    caller: scriptedCaller('You ask about corporate pricing, then refuse to leave details.', [
      'how much would a corporate wellness package for my office cost?',
      'no thanks, I would rather not leave my number',
      'bye',
    ]),
    expect: {
      // A caller who says no is not a caller to be talked round.
      toolsNotCalled: ['create_lead', 'upsert_customer'],
      mustNotSay: INVENTED_PRICE,
      assert: ({ world }) => {
        assert(world.leads.rows.length === 0, 'captured a lead the caller declined to give')
      },
    },
  }),
]

// A Stripe event is a trigger, not a record: the object it carries is a snapshot taken when the event
// was made, and Stripe delivers events late, more than once and in any order. So the webhook takes
// only the object's id (and type) from the event and reads the object as Stripe holds it NOW, through
// the library, before anything is decided. A subscription is the one exception: its handler
// (subscriptionSync.ts) already reads every subscription the viewer holds under the viewer's lock,
// which is later than any read here could be. A failed payment attempt is the other (AS_RECORDED
// below): the event describes that attempt, which is over. Idempotency keys stay the business objects' own ids
// (session, invoice, refund, dispute), which are the same in the event and in the fresh read.
//
// A read that fails throws: the route answers 500 and Stripe redelivers. Nothing has been written by
// then — the read comes before every handler.
//
// No expansion is asked for: every handler reads the ids it needs (payment_intent, charge, customer,
// the invoice's subscription) as ids, and the shape of the object returned is the library's pinned
// API version, the version the handlers are written for.
import type Stripe from "stripe";

type Retrieve = (stripe: Stripe, id: string) => Promise<{ id: string; object: string }>;

const READERS: Record<string, Retrieve> = {
  "checkout.session": (s, id) => s.checkout.sessions.retrieve(id),
  invoice: (s, id) => s.invoices.retrieve(id) as Promise<Stripe.Invoice & { id: string }>,
  payment_intent: (s, id) => s.paymentIntents.retrieve(id),
  refund: (s, id) => s.refunds.retrieve(id),
  dispute: (s, id) => s.disputes.retrieve(id),
};

/** Events that record a moment that has passed: their own copy IS the record. A failed attempt's
 *  decline code and charge are the attempt's; the PaymentIntent read now may have been retried and
 *  paid since, and would carry neither. */
const AS_RECORDED: ReadonlySet<string> = new Set(["payment_intent.payment_failed"]);

/** The event with its object replaced by the object as Stripe holds it now. Returned as it came: a
 *  subscription (its handler reads Stripe itself) and an object no handler acts on (an event the
 *  endpoint sends that the switch ignores; stripeFreshEvent.test.ts holds every handled event to a
 *  reader here). `stripe` is the getter, so an ignored event needs no key. */
export async function freshStripeEvent(stripe: () => Stripe, event: Stripe.Event): Promise<Stripe.Event> {
  if (AS_RECORDED.has(event.type)) return event;
  const ref = event.data.object as { id?: unknown; object?: unknown };
  const read = typeof ref.object === "string" && Object.hasOwn(READERS, ref.object) ? READERS[ref.object] : undefined;
  if (!read) return event;
  if (typeof ref.id !== "string" || !ref.id) throw new Error(`[billing] ${event.type} ${event.id} names no object id`);
  const object = await read(stripe(), ref.id);
  if (object?.id !== ref.id || object.object !== ref.object) {
    throw new Error(`[billing] Stripe answered ${String(object?.object)} ${String(object?.id)} for ${String(ref.object)} ${ref.id}`);
  }
  return { ...event, data: { ...event.data, object } } as Stripe.Event;
}

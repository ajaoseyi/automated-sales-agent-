// Carlot (carlotngn): chauffeured car rentals in Lagos, auctions coming soon.
// Sourced from the car-auction-landing repo: fleet + Dec 2026 rate card
// (lib/fleetFallback.ts), booking rules (lib/rentalPricing.ts,
// components/booking/RentalDetail.tsx), contacts (components/Site.tsx) and
// the auction plan (app/terms/page.tsx).
//
// PLACEHOLDERS (not on the landing page, made up; replace with the real ones):
//   - address (taken from the booking screen mock-up)
//   - agent name, approval threshold
//   - vision and mission wording
// CAC number is left blank on purpose.
import { naira } from "../business";

export const CARLOT_BUSINESS_ID = "00000000-0000-4000-8000-0000000ca410";

const WHERE_WHEN = "14 Admiralty Way, Lekki Phase 1, Lagos. Open 24/7, every day.";
const ALL_DAY = "00:00-24:00";

export const carlotBusiness = {
  id: CARLOT_BUSINESS_ID,
  name: "Carlot",
  category: "Chauffeured car rentals (Lagos) · Car auctions",
  where_when: WHERE_WHEN,
  locations: ["14 Admiralty Way, Lekki Phase 1, Lagos"],
  hours: { mon: ALL_DAY, tue: ALL_DAY, wed: ALL_DAY, thu: ALL_DAY, fri: ALL_DAY, sat: ALL_DAY, sun: ALL_DAY },
  about: [
    "Carlot is a chauffeured car rental service in Lagos. Every car comes with a professional driver, a full tank and a cabin cleaned before every trip.",
    "Customers book by the hour: an airport run (up to 3 hours), 6, 12 or 24 hours, or longer up to 7 days. Carlot runs 24/7. Pickups cover the Island (Lekki, Lagos Island, Ikeja and environs) and the Outskirts (Lagos Mainland, Mowe, Magboro and into Ogun State), and interstate trips are available on 24-hour bookings.",
    "The price is shown before you pay, you pay once through Paystack, and there are no hidden fees. Your driver messages you before pickup. One free stop of up to 20 minutes is included.",
    "The fleet: Toyota Land Cruiser Prado TX-L, Toyota Tacoma, Lexus GX460, Cadillac Escalade and Lexus LX600.",
    "Coming soon, Carlot Auctions: trusted cars from the USA, UK and Canada, inspected overseas and auctioned at prices you can save for. A refundable ₦100,000 deposit gets you a bidding paddle, with shipping and clearing if you want them. Bidding isn't open yet; dates are announced in the Carlot WhatsApp group first.",
  ].join("\n\n"),
  vision: "To be how Lagos gets around and how it buys its next car: a clean, chauffeured ride whenever you need one today, and a fair, open auction for the car you'll own tomorrow.",
  mission: "Fresh cars with a professional driver, clear prices with no hidden fees, and booking that takes four taps.",
  identity: {
    agent_name: "Tayo",
    greeting: "Hi, welcome to Carlot 👋🏾 I'm Tayo. Need a car with a driver in Lagos? Tell me the date, how many hours and where we're picking you up, and I'll give you the price.",
    instagram: "@carlotngn",
    cac_number: "",
    phone: "+234 706 869 2728",
    email: "carlotngn@gmail.com",
    x: "@carlotngn",
    tiktok: "@carlotngn",
    website_terms: "/terms",
    // The agent's booking_link tool: pre-filled booking page on Carlot's site (see
    // draftFromLink in car-auction-landing). Keys are product names, values the site's slugs.
    booking_link: {
      url: "https://www.carlotngn.com/rentals/{item}/book",
      items: {
        "Toyota Land Cruiser Prado TX-L": "toyota-prado-txl",
        "Toyota Tacoma": "toyota-tacoma",
        "Lexus GX460": "lexus-gx460",
        "Cadillac Escalade": "cadillac-escalade",
        "Lexus LX600": "lexus-lx600",
      },
    },
  },
};

// ---------------------------------------------------------------- fleet
type IO = { island: number; outskirts: number };
type Car = {
  name: string;
  specs: string;
  rates: { airport: IO; h6: IO; h12: IO; h24: IO & { interstate: number | null } };
};

const PERKS = "Driver included, full tank, cleaned before every trip, 1 free stop (up to 20 min).";

const FLEET: Car[] = [
  {
    name: "Toyota Land Cruiser Prado TX-L",
    specs: "SUV · 7 seats · Black · TX-L",
    rates: { airport: { island: 120000, outskirts: 170000 }, h6: { island: 120000, outskirts: 170000 }, h12: { island: 170000, outskirts: 220000 }, h24: { island: 270000, outskirts: 320000, interstate: 350000 } },
  },
  {
    name: "Toyota Tacoma",
    specs: "Pickup · 5 seats · TRD · Double cab",
    rates: { airport: { island: 170000, outskirts: 220000 }, h6: { island: 170000, outskirts: 220000 }, h12: { island: 240000, outskirts: 440000 }, h24: { island: 580000, outskirts: 680000, interstate: 780000 } },
  },
  {
    name: "Lexus GX460",
    specs: "SUV · 7 seats · Luxury",
    rates: { airport: { island: 170000, outskirts: 230000 }, h6: { island: 170000, outskirts: 230000 }, h12: { island: 230000, outskirts: 340000 }, h24: { island: 400000, outskirts: 460000, interstate: null } },
  },
  {
    name: "Cadillac Escalade",
    specs: "SUV · 7 seats · Captain chairs",
    rates: { airport: { island: 690000, outskirts: 790000 }, h6: { island: 690000, outskirts: 790000 }, h12: { island: 920000, outskirts: 1040000 }, h24: { island: 1610000, outskirts: 1840000, interstate: null } },
  },
  {
    name: "Lexus LX600",
    specs: "SUV · 7 seats · Flagship",
    rates: { airport: { island: 790000, outskirts: 890000 }, h6: { island: 790000, outskirts: 890000 }, h12: { island: 1150000, outskirts: 1380000 }, h24: { island: 1840000, outskirts: 2070000, interstate: null } },
  },
];

const PLANS = [
  { key: "airport", label: "Airport run (1–3 hrs)", note: "Flat pickup-to-drop-off run within Lagos." },
  { key: "h6", label: "6 hours", note: "Bookings under 6 hours are billed at this rate." },
  { key: "h12", label: "12 hours", note: "Bookings of 7–12 hours are billed at this rate." },
  { key: "h24", label: "24 hours", note: "Bookings over 12 hours are billed at this rate; longer bookings (up to 7 days) are pro-rated by the hour at this rate." },
] as const;

/** One row per car × plan × zone, so the agent can quote exact prices. Amounts in naira. */
export const carlotProducts: Array<{ name: string; variant: string; price: number; in_stock: boolean; description: string }> = FLEET.flatMap((car) => {
  const rows = PLANS.flatMap((p) =>
    (["island", "outskirts"] as const).map((z) => ({
      name: car.name,
      variant: `${p.label} · ${z === "island" ? "Island" : "Outskirts"}`,
      price: car.rates[p.key][z],
      in_stock: true,
      description: `${car.specs}. ${PERKS} ${p.note} Extra hours are 15% of the booking rate per hour.${car.rates.h24.interstate == null ? " Interstate trips for this car are quoted on request." : ""}`,
    })),
  );
  const inter = car.rates.h24.interstate;
  if (inter != null) {
    rows.push({
      name: car.name,
      variant: "24 hours · Interstate",
      price: inter,
      in_stock: true,
      description: `${car.specs}. ${PERKS} Starting rate for interstate trips: 24-hour bookings only, with one full tank at departure from Lagos. Longer trips are pro-rated by the hour.`,
    });
  }
  return rows;
});

// ---------------------------------------------------------------- zones
// Rentals have no separate delivery fee: the zone sets the rate (see products).
export const carlotZones = [
  { zone: "Island", fee: 0, eta: "Pickup at your booked time. Lekki, Lagos Island, Ikeja and environs. Book at least 1 hour ahead." },
  { zone: "Outskirts", fee: 0, eta: "Pickup at your booked time. Lagos Mainland, Mowe, Magboro and trips into Ogun State and environs. Book at least 1 hour ahead." },
  { zone: "Interstate", fee: 0, eta: "Trips beyond Lagos and the Ogun environs. 24-hour bookings or longer only, from Lagos. Prado and Tacoma book online; other cars are quoted on request." },
].map((z) => ({ zone: z.zone, fee_kobo: naira(z.fee), eta: z.eta }));

/** Fixed prices, no discounts; large bookings go to a human. */
export const carlotLimits = {
  max_discount_pct: 0,
  approval_threshold_kobo: naira(5000000),
  refund_window_days: 0,
};

export const CARLOT_HANDOFF_CONTACT = "+234 706 869 2728";

// ---------------------------------------------------------------- protocols
/** Owner-voice answers to the onboarding situations (keys from 0004_seed_situations.sql). */
export const carlotProtocols: Record<string, string> = {
  greeting:
    "Say hi, welcome them to Carlot and introduce yourself as Tayo. One line on what we do: chauffeured cars in Lagos, driver and fuel included, book by the hour. Then ask for the date, the hours they need and the pickup area so you can quote.",
  price_enquiry:
    "Before quoting, confirm three things: which car (or how many seats they need), how long (airport run, 6, 12 or 24 hours, or a number of days) and where pickup is (Island, Outskirts or Interstate). Then give the exact price from the rate card. Mention that the driver and a full tank are included and there are no hidden fees. If they only ask 'how much?', give the 'from' price for that car (the 6-hour Island rate) and ask the three questions.",
  haggling:
    "Our prices are fixed, the same for everyone, and already include the driver and fuel. Say no politely and don't offer a discount. If the budget is tight, suggest a cheaper car (the Prado starts at ₦120,000) or a shorter plan. If they're booking several cars or many days, pass it to the team for a quote.",
  bulk_order:
    "Several cars at once, weddings, events, corporate or week-long bookings: take the details (dates, hours, number of cars, pickup areas, contact number) and hand over to the team. They confirm availability and send a quote. Don't promise a discount.",
  out_of_stock:
    "If a car isn't available for their time, offer another car with the same seats (the Prado, GX460, Escalade and LX600 all seat 7; the Tacoma seats 5) or a different pickup time. We don't take waitlists for rentals.",
  payment_methods:
    "Payment is through Paystack only, by card or bank transfer, inside the booking link. Pay once, upfront; the booking is confirmed when the payment is verified. We don't take cash or pay-on-pickup, and we don't take transfers to a personal account.",
  payment_proof:
    "Don't confirm a booking from a screenshot. Paystack confirms payments automatically, usually within a few minutes. If they paid and the booking still shows 'pending payment' after 15 minutes, get the booking reference (it looks like CRL-RNT-1031) and hand over to the team to check.",
  failed_payment:
    "Ask them to open the same booking and tap pay again; they can switch between card and bank transfer in Paystack. If it fails twice, check the card is enabled for online payments or try another card. Still failing: hand over with the booking reference.",
  delivery_areas:
    "Island covers Lekki, Lagos Island, Ikeja and environs. Outskirts covers Lagos Mainland, Mowe, Magboro and trips into Ogun State and environs, and costs a little more. Anything further is Interstate: trips start from Lagos and are for 24-hour bookings or longer. If you're not sure which zone an address is in, ask the team. The Prado and Tacoma can be booked for interstate online; the GX460, Escalade and LX600 are quoted on request, so hand those over.",
  delivery_time:
    "The car comes at the pickup time they book. Bookings need at least 1 hour's notice and can be made up to 90 days ahead. The driver messages before pickup. Late-night bookings are fine as long as there's an hour's notice.",
  late_delivery:
    "If the driver is late or hasn't messaged, apologise, get the booking reference and pickup address, and hand over to the team straight away so they can call the driver. Don't guess an arrival time.",
  wrong_item:
    "If a different car arrives from the one booked, apologise and hand over to the team immediately with the booking reference. They'll swap the car or adjust the price; the customer never pays more.",
  damaged_item:
    "If the car arrives dirty or with a problem (AC not working, damage), ask for a photo and the booking reference, apologise, and hand over to the team. We clean every car before every trip, so this is treated as urgent.",
  refund_request:
    "Customers can cancel from 'My bookings'. Cancelling more than 60 minutes before pickup is free; within 60 minutes it costs 25% of the booking. The money goes back to their Carlot credit, which they can use on another booking or refund to their card from the wallet in the Carlot app. Any other refund request or complaint goes to the team.",
  custom_order:
    "For trips longer than 7 days, interstate in a car that's 'on request', extra stops planned in advance, or a special route, take the details and hand over to the team for a quote. To change a pickup, they must tell us at least 60 minutes before. Extra stops after the free one are 50% of the hourly rate.",
  after_hours:
    "We run 24/7, so there's no after-hours mode: reply and help them book at any time, with at least 1 hour's notice before pickup. Hand over to the team whenever it's needed, day or night.",
  rude_customer:
    "Stay calm and polite and keep replies short. Don't argue. If they keep insulting you, say you're passing them to a member of the team and hand over.",
  trust_check:
    "Share how to check us: the booking happens on our site and payment goes through Paystack, never to a personal account. They can call us on 0706 869 2728, email carlotngn@gmail.com, and see our cars and trips on Instagram, X and TikTok at @carlotngn. Prices are on the site before you pay.",
  product_advice:
    "Ask how many people, how much luggage and the occasion. For most trips the Prado is the best value (7 seats, from ₦120,000). The Tacoma pickup suits luggage or gear (5 seats). For weddings, VIPs or a statement arrival, suggest the Escalade (captain chairs) or the Lexus LX600 (our flagship). The GX460 is a comfortable luxury 7-seater in between.",
  promo:
    "No promotions right now. Say prices are fixed and include the driver and fuel, and that new cars, launch rates and auction dates are announced in the Carlot WhatsApp group first. For auctions: bidding isn't open yet; when it opens, a refundable ₦100,000 deposit gets a paddle and winners pay within 48 hours. Don't take auction payments or promise a car or price.",
};

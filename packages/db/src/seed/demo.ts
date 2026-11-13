// Fictional demo business. Every name, number and account here is made up.
import { naira } from "../business.js";

export const DEMO_BUSINESS_ID = "00000000-0000-4000-8000-00000000d3e0";

export const demoBusiness = {
  id: DEMO_BUSINESS_ID,
  name: "Kemi's Closet (Demo)",
  category: "Fashion & accessories",
  locations: ["Shop 14, Fictional Plaza, Allen Avenue, Ikeja, Lagos (demo address)"],
  hours: { mon: "09:00-19:00", tue: "09:00-19:00", wed: "09:00-19:00", thu: "09:00-19:00", fri: "09:00-19:00", sat: "10:00-17:00", sun: "closed" },
  about:
    "Kemi's Closet is a (fictional) Lagos fashion and accessories store selling Ankara, Adire and Aso-Oke pieces, bags, shoes and jewellery. We sell mostly on Instagram and WhatsApp and deliver across Lagos and interstate.",
  vision: "To make proudly Nigerian fashion easy to buy for every occasion.",
  mission: "Quality pieces, honest prices, and fast, friendly service on WhatsApp.",
  identity: {
    agent_name: "Tolu",
    greeting: "Hello! Welcome to Kemi's Closet 👋🏾 How can I help you today?",
    cac_number: "RC-0000000 (demo)",
    instagram: "@kemiscloset.demo",
  },
};

export const demoProducts: Array<{ name: string; variant: string | null; price: number; in_stock: boolean; description: string }> = [
  { name: "Ankara Wrap Dress", variant: "S / M / L", price: 28500, in_stock: true, description: "Midi wrap dress in bold Ankara print, adjustable tie waist." },
  { name: "Adire Two-Piece Set", variant: "S / M / L / XL", price: 35000, in_stock: true, description: "Hand-dyed Adire top and wide-leg trousers, indigo." },
  { name: "Aso-Oke Gele (pre-tied)", variant: "Gold / Wine / Emerald", price: 18000, in_stock: true, description: "Ready-to-wear auto-gele, adjustable at the back." },
  { name: "Senator Kaftan (Men)", variant: "M / L / XL / XXL", price: 42000, in_stock: true, description: "Tailored senator kaftan in cotton blend, with trousers." },
  { name: "Agbada Set (3-piece)", variant: "L / XL / XXL", price: 85000, in_stock: true, description: "Embroidered agbada, inner kaftan and trousers." },
  { name: "Beaded Statement Necklace", variant: null, price: 12500, in_stock: true, description: "Handmade multi-strand beaded necklace." },
  { name: "Coral Bead Bracelet", variant: null, price: 6500, in_stock: true, description: "Faux-coral bead bracelet, stretch fit." },
  { name: "Gold-tone Hoop Earrings", variant: "Small / Large", price: 4500, in_stock: true, description: "Lightweight hoops, nickel-free." },
  { name: "Leather Tote Bag", variant: "Tan / Black", price: 38000, in_stock: true, description: "Genuine leather tote, fits a 14-inch laptop." },
  { name: "Mini Crossbody Bag", variant: "Black / Nude", price: 22000, in_stock: true, description: "Structured mini bag with gold chain strap." },
  { name: "Bridal Clutch", variant: "Silver / Gold", price: 26000, in_stock: true, description: "Beaded evening clutch for weddings and owambe." },
  { name: "Block-heel Sandals", variant: "Sizes 37-41", price: 19500, in_stock: true, description: "Comfortable 6cm block heels, ankle strap." },
  { name: "Men's Palm Slippers", variant: "Sizes 40-46", price: 16000, in_stock: true, description: "Handmade leather palm slippers." },
  { name: "Silk Head Wrap", variant: "Assorted colours", price: 7000, in_stock: true, description: "Satin-silk head wrap, 180cm." },
  { name: "Kids' Ankara Dress", variant: "Ages 2-10", price: 11000, in_stock: false, description: "Puff-sleeve Ankara dress for girls." },
];

export const demoZones = [
  { zone: "Lagos Mainland", fee: 2500, eta: "1-2 working days" },
  { zone: "Lagos Island", fee: 3500, eta: "1-2 working days" },
  { zone: "Interstate", fee: 6000, eta: "3-5 working days (via courier)" },
].map((z) => ({ zone: z.zone, fee_kobo: naira(z.fee), eta: z.eta }));

export const demoLimits = {
  max_discount_pct: 10,
  approval_threshold_kobo: naira(250000),
  refund_window_days: 3,
};

export const demoBank = {
  account_name: "Kemi's Closet Demo Ltd",
  bank: "Fictional Demo Bank",
  account_number: "0000000000",
};

/** Seed users. Emails on example.com never deliver; set SEED_OWNER_EMAIL to log in as owner. */
export const demoUsers = {
  owner: { id: "demo-owner", name: "Kemi Demo (Owner)", email: "owner@example.com" },
  admin: { id: "demo-admin", name: "Bayo Demo (Admin)", email: "admin@example.com" },
  team: { id: "demo-team", name: "Ngozi Demo (Team)", email: "team@example.com" },
};

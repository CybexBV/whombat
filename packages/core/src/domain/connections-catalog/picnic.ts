import { z } from 'zod';
import type { JsonObject } from '../common.js';
import {
  PICNIC_USER_AGENT,
  PicnicCartAddArgs,
  PicnicCartSetArgs,
  PicnicDeliveriesArgs,
  PicnicFavoritesArgs,
  PicnicNoArgs,
  PicnicProductArgs,
  PicnicPromotionsArgs,
  PicnicRecipeCartArgs,
  PicnicRecipesArgs,
  PicnicSearchArgs,
  PicnicSlotSelectArgs,
  PicnicSlotsArgs,
} from '../picnic.js';
import type { CatalogEntryInput, ConnectionToolDef } from './shared.js';

const tool = (
  name: string,
  title: string,
  description: string,
  schema: z.ZodType = PicnicNoArgs,
  access: 'read' | 'write' = 'read',
  sensitive = false,
): ConnectionToolDef => ({
  name,
  title,
  description,
  access,
  ...(sensitive ? { sensitive: true } : {}),
  inputSchema: z.toJSONSchema(schema) as JsonObject,
});

export const PICNIC_TOOLS: readonly ConnectionToolDef[] = [
  tool(
    'picnic_search',
    'Search Picnic',
    'Search Picnic’s products (or recipes with context: MEALS). Returns product ids, names, pack sizes, prices, promotions, cart quantities and whether the person bought them before.',
    PicnicSearchArgs,
  ),
  tool(
    'picnic_product',
    'Look at a product',
    'Read one product’s full details: description, ingredients, allergens, nutrition, price per kg/litre/piece and active promotions. Set cheaperAlternatives to compare cheaper similar items.',
    PicnicProductArgs,
  ),
  tool(
    'picnic_cart',
    'See the shopping cart',
    'Read the current Picnic shopping cart: items, quantities, prices, unavailable items and replacements, recipes in the cart, deposits, total, minimum order value and selected delivery slot.',
  ),
  tool(
    'picnic_slots',
    'See delivery slots',
    'List open Picnic delivery slots (optionally for one YYYY-MM-DD date), with each slot’s id, time window, green-choice flag, minimum order value and availability, plus the selected slot.',
    PicnicSlotsArgs,
  ),
  tool(
    'picnic_deliveries',
    'See deliveries',
    'List upcoming or recent past Picnic deliveries. Pass deliveryId to read one delivery in full (with items when includeItems is true) and live driver arrival estimate when on the way.',
    PicnicDeliveriesArgs,
  ),
  tool(
    'picnic_favorites',
    'See usual groceries',
    'List products the person regularly buys on Picnic (grouped by aisle). Pass aisleId to read one aisle in full.',
    PicnicFavoritesArgs,
  ),
  tool(
    'picnic_promotions',
    'See this week’s offers',
    'List Picnic’s current promotions by section, or pass groupId to see all products in one offer.',
    PicnicPromotionsArgs,
  ),
  tool(
    'picnic_recipes',
    'See recipes',
    'List the person’s saved recipes (saved) or own recipes (own), or pass action: get with recipeId to read one recipe’s ingredients, allergens and steps.',
    PicnicRecipesArgs,
  ),
  tool(
    'picnic_cart_add',
    'Add to cart',
    'Add one or more products by productId and count to the Picnic cart, and return the updated cart summary. Never places or pays for an order.',
    PicnicCartAddArgs,
    'write',
  ),
  tool(
    'picnic_cart_set',
    'Change cart quantity',
    'Set the exact quantity of a product in the Picnic cart (0 removes it), and return the updated cart summary.',
    PicnicCartSetArgs,
    'write',
  ),
  tool(
    'picnic_cart_clear',
    'Empty the cart',
    'Remove every item from the Picnic shopping cart. Always asks a person first.',
    PicnicNoArgs,
    'write',
    true,
  ),
  tool(
    'picnic_slot_select',
    'Pick a delivery slot',
    'Select a delivery slot for the current Picnic cart using slotId from picnic_slots. Does not place or pay for the order.',
    PicnicSlotSelectArgs,
    'write',
  ),
  tool(
    'picnic_recipe_cart',
    'Add or remove a recipe in the cart',
    'Add a Picnic recipe’s ingredients to the cart (for a portion count) or remove a recipe from the cart.',
    PicnicRecipeCartArgs,
    'write',
  ),
];

/**
 * Picnic online supermarket (docs/decisions/picnic.md): Netherlands, Germany and France, through Picnic’s mobile app
 * API (unofficial, marked Beta). Sign in once exchanges email, password and an SMS code when asked for Picnic’s
 * long-lived `x-picnic-auth` token and drops the password. Checkout and payment stay in the Picnic app.
 */
export const entry = {
  id: 'picnic',
  name: 'Picnic',
  category: 'home',
  description: 'Your Picnic shopping cart, products, delivery slots, deliveries and recipes.',
  tagline: 'Groceries, cart and delivery slots',
  beta: true,
  betaNote:
    'Picnic has no official API, so Whombat talks to Picnic the way its app does. You still confirm and pay in the Picnic app, and Picnic updates can occasionally break this connection.',
  signIn: [
    {
      kind: 'password',
      label: 'Sign in with Picnic',
      account: {
        label: 'Email',
        placeholder: 'you@example.com',
        help: 'The email address of your Picnic account.',
      },
      secondFactor: 'asked',
      creates:
        'A sign-in token for your Picnic account. Whombat uses your password once, asks for an SMS code if Picnic sends one, and never keeps your password.',
      serviceLimits: false,
    },
    {
      kind: 'token',
      label: 'Sign-in',
      auth: { type: 'header', name: 'x-picnic-auth', template: '{secret}' },
      secretLabel: 'Picnic sign-in',
      secretHelp: 'Sign in again with your Picnic email and password.',
      storedOnly: true,
    },
  ],
  fields: [
    {
      id: 'country',
      label: 'Country',
      kind: 'select',
      required: true,
      default: 'nl',
      options: [
        { value: 'nl', label: 'Netherlands' },
        { value: 'de', label: 'Germany' },
        { value: 'fr', label: 'France' },
      ],
      help: 'The country your Picnic account is in.',
    },
  ],
  transport: 'rest',
  baseUrl: 'https://storefront-prod.{country}.picnicinternational.com/api/15',
  mcpPath: null,
  mcpMissingHint: null,
  check: {
    kind: 'request',
    method: 'GET',
    path: '/user',
    headers: {
      'user-agent': PICNIC_USER_AGENT,
      Accept: 'application/json',
    },
    okJsonPath: 'user_id',
    failures: [
      {
        status: [403],
        bodyPattern: '<html|<!doctype|cloudflare|access denied|forbidden',
        refused: false,
        text: 'Picnic temporarily slowed down requests. Wait a few minutes and try again.',
      },
      {
        status: [429],
        refused: false,
        text: 'Picnic is busy right now. Wait a few minutes and try again.',
      },
    ],
  },
  tools: [...PICNIC_TOOLS],
  request: null,
  guide:
    'Picnic online supermarket (Beta, unofficial app API). Use the typed picnic_* tools: picnic_search finds products (prefer items marked boughtBefore when matching usual groceries, or check picnic_favorites first), picnic_product gives ingredients/allergens/nutrition and optional cheaperAlternatives, picnic_cart reads the current cart and selected slot, picnic_cart_add and picnic_cart_set update the cart, picnic_cart_clear empties it (always asks), picnic_slots lists open delivery windows and picnic_slot_select picks one, picnic_deliveries lists upcoming/past orders and live ETA for one deliveryId, picnic_promotions lists weekly offers, and picnic_recipes / picnic_recipe_cart handle recipes. Prices are in euros (priceCents in cents). Whombat cannot check out or pay: tell the person their cart or slot is ready to confirm in the Picnic app.',
  sensitive: [],
  docsUrl: 'https://picnic.app/',
  tokenUrl: null,
  handle: 'picnic',
  access: {
    read: 'The agent can search Picnic, see your cart, delivery slots, deliveries, offers and recipes, and change nothing.',
    manage:
      'The agent can also add and change items in your cart, pick a delivery slot and manage recipes in your cart. Emptying the cart asks you first, and you always confirm and pay in the Picnic app.',
  },
} satisfies CatalogEntryInput;

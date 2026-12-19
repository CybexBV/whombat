import type { z } from 'zod';
import {
  PICNIC_USER_AGENT,
  PicnicCartAddArgs,
  PicnicCartSetArgs,
  PicnicDeliveriesArgs,
  PicnicFavoritesArgs,
  PicnicForgottenArgs,
  PicnicMyOffersArgs,
  PicnicNoArgs,
  PicnicProductArgs,
  PicnicPromotionsArgs,
  PicnicRecipeCartArgs,
  PicnicRecipeCreateArgs,
  PicnicRecipesArgs,
  PicnicReplacementsArgs,
  PicnicSearchArgs,
  PicnicShowProductsArgs,
  PicnicSlotSelectArgs,
  PicnicSlotsArgs,
} from '../picnic.js';
import { lazyToolDef } from './lazy-schema.js';
import type { CatalogEntryInput, ConnectionToolDef } from './shared.js';

const tool = (
  name: string,
  title: string,
  description: string,
  schema: z.ZodType = PicnicNoArgs,
  access: 'read' | 'write' = 'read',
  sensitive = false,
): ConnectionToolDef =>
  lazyToolDef(
    {
      name,
      title,
      description,
      access,
      ...(sensitive ? { sensitive: true } : {}),
    },
    schema,
  );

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
    'picnic_my_offers',
    'Match offers to your usuals',
    'In one fast call, match this week’s Picnic promotions against your favorites and recent order history, comparing offer prices against what you normally paid and suggesting bundle quantities (like 2 for 1+1). Returns imageId for each match so you can show them with picnic_show_products.',
    PicnicMyOffersArgs,
  ),
  tool(
    'picnic_show_products',
    'Show interactive product card',
    'Post an interactive product card with real Picnic product photos, offer badges, prices and checkboxes directly in this chat thread so the person can tick items and tap Add selected to cart in one tap. Always use this instead of long bullet lists when presenting offers, search picks, forgotten staples or replacements.',
    PicnicShowProductsArgs,
  ),
  tool(
    'picnic_forgotten',
    'Check forgotten staples and cart readiness',
    'Check the current cart against Picnic’s “Niets vergeten?” suggestions and your frequently ordered staples, plus minimum order gap, unpicked delivery slot and unavailable items.',
    PicnicForgottenArgs,
  ),
  tool(
    'picnic_replacements',
    'Find replacements for unavailable items',
    'List Picnic’s suggested replacement products (with prices and imageId) for one unavailable cart productId, or for every unavailable item in the current cart when productId is omitted.',
    PicnicReplacementsArgs,
  ),
  tool(
    'picnic_recipes',
    'See recipes',
    'List the person’s saved recipes (saved) or own recipes (own), or pass action: get with recipeId to read one recipe’s ingredients, allergens and steps.',
    PicnicRecipesArgs,
  ),
  tool(
    'picnic_recipe_create',
    'Save a recipe to Picnic',
    'Create a reusable user-defined recipe in Picnic with products, portion count and optional preparation notes so the person can add it to their cart anytime.',
    PicnicRecipeCreateArgs,
    'write',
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
    'Picnic online supermarket (Beta, unofficial app API). Use the typed picnic_* tools: for weekly offers based on favorites or order history, call picnic_my_offers first (one fast call instead of paging favorites, deliveries and promotions separately). Whenever showing multiple products to choose from (weekly offers, search picks, forgotten staples or replacements), call picnic_show_products with each item’s imageId, price, badge, short note and bundle count (e.g. count: 2 for 1+1) so the person gets an interactive card with real product photos and one-tap Add selected to cart — then write just 1–2 short sentences beside the card instead of repeating every product in text. Use picnic_forgotten before order cut-off to check missing staples, minimum order gap, unpicked slot and unavailable items, picnic_replacements to get swap options for out-of-stock cart items, picnic_search / picnic_product for catalog lookups and cheaperAlternatives, picnic_cart / picnic_cart_add / picnic_cart_set / picnic_cart_clear for the cart, picnic_slots / picnic_slot_select for delivery windows, picnic_deliveries for orders and live ETA, and picnic_recipes / picnic_recipe_create / picnic_recipe_cart for recipes. Prices are in euros (priceCents in cents). Whombat cannot check out or pay: tell the person their cart or slot is ready to confirm in the Picnic app.',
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

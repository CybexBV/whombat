import { z } from 'zod';

/** Countries Picnic operates in (`storefront-prod.<country>.picnicinternational.com`). */
export const PICNIC_COUNTRIES = ['nl', 'de', 'fr'] as const;

export const PicnicCountry = z.enum(PICNIC_COUNTRIES);

export type PicnicCountry = z.infer<typeof PicnicCountry>;

/** Mobile app header values matching `picnic-api` 5.7.1. */
export const PICNIC_AGENT = '30100;1.253.1-15633;';
export const PICNIC_USER_AGENT = 'okhttp/4.9.0';

export const PicnicNoArgs = z.object({});

const PicnicId = z.string().trim().min(1).max(80);
const PicnicRecipeRef = z.string().trim().min(1).max(200);

export const PicnicSearchArgs = z.object({
  query: z.string().trim().min(1).max(120).describe('Words to search for, like “melk” or “pasta”'),
  context: z
    .enum(['PRODUCTS', 'MEALS'])
    .optional()
    .describe('PRODUCTS (default) to search groceries, or MEALS to search Picnic recipes'),
  sorting: z
    .enum(['RELEVANCE', 'PRICE_ASC', 'PRICE_DESC', 'UNIT_PRICE_ASC', 'UNIT_PRICE_DESC'])
    .optional()
    .describe('Sort order for products (default RELEVANCE)'),
  limit: z.number().int().min(1).max(25).optional().describe('Maximum items to return (default 10, max 25)'),
});

export const PicnicProductArgs = z.object({
  productId: PicnicId.describe('The product id from picnic_search, picnic_cart or picnic_favorites'),
  cheaperAlternatives: z
    .boolean()
    .optional()
    .describe('Also list similar products that cost less per kg, litre or piece'),
});

export const PicnicSlotsArgs = z.object({
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe('Filter slots to one date (YYYY-MM-DD); omit for all open slots'),
});

export const PicnicDeliveriesArgs = z.object({
  status: z
    .enum(['upcoming', 'past', 'all'])
    .optional()
    .describe('Which deliveries to list when deliveryId is omitted (default upcoming)'),
  deliveryId: PicnicId.optional().describe('One delivery id to read in full, with live ETA if on the way'),
  includeItems: z
    .boolean()
    .optional()
    .describe('Include the delivered or ordered items when reading one delivery'),
});

export const PicnicFavoritesArgs = z.object({
  aisleId: PicnicId.optional().describe('One aisle id from a previous picnic_favorites call to read in full'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(60)
    .optional()
    .describe('Maximum products to return (default 30, max 60)'),
});

export const PicnicPromotionsArgs = z.object({
  section: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .optional()
    .describe('Filter to one section title (partial match)'),
  groupId: PicnicId.optional().describe('One promotion group id to list all products in that offer'),
  limit: z.number().int().min(1).max(40).optional().describe('Maximum items to return (default 20, max 40)'),
});

export const PicnicRecipesArgs = z.object({
  action: z
    .enum(['saved', 'own', 'get'])
    .optional()
    .describe('saved (default): saved recipes; own: user-created recipes; get: one recipe by recipeId'),
  recipeId: PicnicRecipeRef.optional().describe('A recipe id (or Picnic recipe link) when action is get'),
  portions: z.number().int().min(1).max(20).optional().describe('Portions to calculate quantities for'),
});

export const PicnicCartAddArgs = z.object({
  items: z
    .array(
      z.object({
        productId: PicnicId.describe('The product id to add'),
        count: z.number().int().min(1).max(50).default(1).describe('How many to add (default 1)'),
      }),
    )
    .min(1)
    .max(30)
    .describe('One or more products to add to the cart'),
});

export const PicnicCartSetArgs = z.object({
  productId: PicnicId.describe('The product id in the cart'),
  count: z.number().int().min(0).max(50).describe('Desired total quantity in the cart (0 removes the item)'),
});

export const PicnicSlotSelectArgs = z.object({
  slotId: z.string().trim().min(1).max(120).describe('The delivery slot id from picnic_slots'),
});

export const PicnicRecipeCartArgs = z.object({
  action: z.enum(['add', 'remove']).describe('add the recipe’s ingredients to the cart, or remove them'),
  recipeId: PicnicRecipeRef.describe('The recipe id (or Picnic recipe link)'),
  portions: z.number().int().min(1).max(20).optional().describe('Portions when adding to the cart'),
  dayOffset: z
    .number()
    .int()
    .min(0)
    .max(14)
    .optional()
    .describe('Optional delivery day offset (0 = earliest) when adding'),
});

export const PicnicMyOffersArgs = z.object({
  limit: z
    .number()
    .int()
    .min(1)
    .max(20)
    .optional()
    .describe('Maximum matched offers to return (default 12, max 20)'),
  historyOrders: z
    .number()
    .int()
    .min(1)
    .max(10)
    .optional()
    .describe(
      'Recent completed deliveries to inspect for usual groceries and past prices (default 6, max 10)',
    ),
  includeOtherHighlights: z
    .boolean()
    .optional()
    .describe(
      'Also include top general weekly offers not found in favorites or order history (default false)',
    ),
});

export const PicnicShowProductsArgs = z.object({
  title: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .describe('Short card title, like “This week’s offers on your usuals”'),
  body: z
    .string()
    .trim()
    .max(400)
    .optional()
    .describe('Optional one-line context above the products (for example cart total or offer summary)'),
  submitLabel: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .optional()
    .describe('Submit button label (default “Add selected to cart”)'),
  items: z
    .array(
      z.object({
        productId: PicnicId.describe('Picnic product id (selling unit id, e.g. s1004201)'),
        name: z.string().trim().min(1).max(80).describe('Product name'),
        count: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe('Quantity to add when ticked (default 1; use 2 for 1+1, 3 for 2+1)'),
        price: z
          .string()
          .trim()
          .max(24)
          .optional()
          .describe('Short formatted price, e.g. “€2.49” or “2 for €4.99”'),
        badge: z
          .string()
          .trim()
          .max(24)
          .optional()
          .describe('Short promo or highlight pill, e.g. “1+1 gratis” or “−25%”'),
        note: z
          .string()
          .trim()
          .max(180)
          .optional()
          .describe('Short plain detail (pack size, price vs usual, or why it matches)'),
        imageId: z
          .string()
          .trim()
          .min(1)
          .max(160)
          .optional()
          .describe('Product imageId from Picnic tools so the card shows the real product photo'),
        selected: z.boolean().optional().describe('Pre-tick this item by default (default false)'),
      }),
    )
    .min(1)
    .max(12)
    .describe('Products to display on the interactive picker card (1 to 12 items)'),
});

export const PicnicForgottenArgs = z.object({
  limit: z
    .number()
    .int()
    .min(1)
    .max(20)
    .optional()
    .describe('Maximum missing usual staples to return (default 10, max 20)'),
  historyOrders: z
    .number()
    .int()
    .min(1)
    .max(10)
    .optional()
    .describe('Recent completed deliveries to inspect for recurring staples (default 6, max 10)'),
});

export const PicnicReplacementsArgs = z.object({
  productId: PicnicId.optional().describe(
    'Unavailable cart product id; omit to read replacements for every unavailable item currently in the cart',
  ),
});

export const PicnicRecipeCreateArgs = z.object({
  name: z.string().trim().min(1).max(43).describe('Recipe name in Picnic (at most 43 characters)'),
  portions: z
    .number()
    .int()
    .min(1)
    .max(20)
    .optional()
    .describe('Default number of portions the quantities are based on (default 4)'),
  note: z
    .string()
    .trim()
    .max(2000)
    .optional()
    .describe('Optional plain-text preparation steps or notes saved on the recipe'),
  ingredients: z
    .array(
      z.object({
        productId: PicnicId.describe('Picnic product id (selling unit id)'),
        quantity: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe('Number of selling units for the default portions (default 1)'),
      }),
    )
    .min(1)
    .max(30)
    .describe('Products to include in the recipe'),
});

/** Plain-English approval and Done-recently words for Picnic write tools. */
import type { CallWords } from '../connections/adapters/index';

export const PICNIC_CALL_WORDS: CallWords = {
  ask(tool, args) {
    switch (tool) {
      case 'picnic_cart_clear':
        return 'empty your Picnic cart';
      case 'picnic_cart_add': {
        const items = Array.isArray(args.items) ? args.items : [];
        return items.length === 1
          ? 'add 1 item to your Picnic cart'
          : `add ${items.length} items to your Picnic cart`;
      }
      case 'picnic_cart_set': {
        const count = typeof args.count === 'number' ? args.count : null;
        return count === 0
          ? 'remove an item from your Picnic cart'
          : 'update an item quantity in your Picnic cart';
      }
      case 'picnic_slot_select':
        return 'pick a Picnic delivery slot';
      case 'picnic_recipe_cart':
        return args.action === 'remove'
          ? 'remove a recipe from your Picnic cart'
          : 'add a recipe’s ingredients to your Picnic cart';
      case 'picnic_recipe_create':
        return typeof args.name === 'string' && args.name.trim()
          ? `save the recipe “${args.name.trim()}” in Picnic`
          : 'save a new recipe in Picnic';
      default:
        return null;
    }
  },
  done(tool, args, result) {
    if (!result.ok || result.isError) return null;
    switch (tool) {
      case 'picnic_cart_clear':
        return 'Emptied your Picnic cart.';
      case 'picnic_cart_add':
        return 'Added items to your Picnic cart.';
      case 'picnic_cart_set':
        return args.count === 0 ? 'Removed the item from your Picnic cart.' : 'Updated your Picnic cart.';
      case 'picnic_slot_select':
        return 'Picked the Picnic delivery slot.';
      case 'picnic_recipe_cart':
        return args.action === 'remove'
          ? 'Removed the recipe from your Picnic cart.'
          : 'Added the recipe’s ingredients to your Picnic cart.';
      case 'picnic_recipe_create':
        return typeof args.name === 'string' && args.name.trim()
          ? `Saved “${args.name.trim()}” to your Picnic recipes.`
          : 'Saved the recipe to Picnic.';
      default:
        return null;
    }
  },
};

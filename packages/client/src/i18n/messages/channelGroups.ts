import { treeCatalogs } from '../tree';

export const CHANNEL_GROUPS_WORDS = treeCatalogs(
  'channelGroups',
  {
    favourites: 'Favourites',
    expand: 'Show channels on {whombat}',
    collapse: 'Hide channels on {whombat}',
    channelOn: '#{channel} on {whombat}',
    addFavourite: 'Add to favourites',
    removeFavourite: 'Remove from favourites',
    addLabel: 'Add #{channel} on {whombat} to favourites',
    removeLabel: 'Remove #{channel} on {whombat} from favourites',
    messageIn: 'Message #{channel} on {whombat}…',
    replyIn: 'Reply in #{channel} on {whombat}…',
  },
  {
    favourites: 'Favorieten',
    expand: 'Toon kanalen op {whombat}',
    collapse: 'Verberg kanalen op {whombat}',
    channelOn: '#{channel} op {whombat}',
    addFavourite: 'Toevoegen aan favorieten',
    removeFavourite: 'Verwijderen uit favorieten',
    addLabel: 'Voeg #{channel} op {whombat} toe aan je favorieten',
    removeLabel: 'Verwijder #{channel} op {whombat} uit je favorieten',
    messageIn: 'Bericht in #{channel} op {whombat}…',
    replyIn: 'Reageer in #{channel} op {whombat}…',
  },
);

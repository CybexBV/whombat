/**
 * Home API 2.16: every dashboard a person may see in their list (Whombat home.md HOM-269).
 *
 * The Home box keeps up to `HOME_DASHBOARDS_MAX` shared dashboards and, besides them, up to
 * `HOME_PERSONAL_DASHBOARDS_MAX` personal ones for each person. Below 2.16 the `dashboards` list held 16 in all, so
 * someone with 16 shared ones and personal ones of their own lost some from it. From 2.16 it holds every dashboard
 * the person may see, the shared ones and their own personal ones (`HOME_DASHBOARDS_LIST_MAX`). An asker below 2.16
 * hears the list as 2.15 had it: its own personal ones and its start stay, and the last shared ones by name are left
 * out to make 16 (`answerForMinor`).
 */

/** The minor of major 2 whose `dashboards` list holds the shared dashboards and the person's own personal ones. */
export const HOME_PERSONAL_DASHBOARDS_MINOR = 16;

/** The most personal dashboards the Home box keeps for each person, besides the shared ones; one more is `full`. */
export const HOME_PERSONAL_DASHBOARDS_MAX = 8;

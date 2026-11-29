-- The shape of the assistant's replies per day, last 14 days, and over all of them (docs/decisions/dusty-replies.md).
-- Read-only: counts and percentages, never a message's words. The runner logs the same per answer as `reply.shape`.
--
--   psql "$DATABASE_URL" -f apps/server/scripts/reply-shape.sql
--
-- question: ends with a question mark, or asks with the usual words (“shall I”, “want me to”, “zal ik” …). The two
-- button percentages are of the questions: how many of them came with quick replies, and how many without.
-- heading / list / table: a Markdown heading or a bold line alone, a bullet or numbered item, a table's rule line.
with replies as (
  select m.created_at, m.text, m.suggestions, m.more, m.asks
    from messages m
    join principals p on p.id = m.author_id
   where p.kind = 'agent' and p.system is null
     and m.deleted_at is null and not m.outsiders_run and m.provenance is null
     and m.created_at >= now() - interval '14 days'
),
shaped as (
  select created_at::date as day,
         length(text) as chars,
         cardinality(suggestions) > 0 as buttons,
         more is not null as offers_more,
         asks,
         (text ~ '\?[[:space:]"”’)\]]*$'
           or text ~* '(want me to|shall i|should i|would you like|do you want|which one|let me know|zal ik|wil je|moet ik|welke)')
           as question,
         text ~ '(^|\n)(#{1,6}[ \t]+[^[:space:]]|\*\*[^*\n]+\*\*:?[ \t]*(\n|$))' as heading,
         text ~ '(^|\n)[ \t]*([-*+•]|[0-9]+[.)])[ \t]+[^[:space:]]' as list,
         text ~ '(^|\n)[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*\|' as tabled
    from replies
)
select day,
       count(*) as messages,
       percentile_cont(0.5) within group (order by chars)::int as median_chars,
       round(100.0 * count(*) filter (where chars > 500) / nullif(count(*), 0), 1) as pct_over_500,
       count(*) filter (where question) as questions,
       round(100.0 * count(*) filter (where question and buttons) / nullif(count(*) filter (where question), 0), 1)
         as pct_questions_with_buttons,
       round(100.0 * count(*) filter (where question and not buttons) / nullif(count(*) filter (where question), 0), 1)
         as pct_questions_without_buttons,
       round(100.0 * count(*) filter (where asks) / nullif(count(*), 0), 1) as pct_asks,
       round(100.0 * count(*) filter (where offers_more) / nullif(count(*), 0), 1) as pct_more_detail,
       count(*) filter (where heading) as with_heading,
       count(*) filter (where list) as with_list,
       count(*) filter (where tabled) as with_table
  from shaped
 group by grouping sets ((day), ())
 order by day nulls last;

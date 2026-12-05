# Runs as the postgres user once PostgreSQL accepts connections, before anything that waits for it starts.
#
# A database sorts text by the C library's rules for its locale, and PostgreSQL records their version when the
# database is made. An update that brings another C library may bring other rules: the indexes on text could then be
# out of order (a lookup misses a row, a unique index lets a duplicate in), and every connection warns. So each database
# whose recorded version differs from the C library's has its indexes rebuilt, then the new version recorded.
#
# One index at a time, so one that can't be rebuilt doesn't stop the rest. When one fails, the old version stays
# recorded: the warning goes on and the next start tries again. PostgreSQL starts either way, as before this check.

if ! stale=$(psql -X -At -F '|' -d postgres -c "
  SELECT datname, coalesce(datcollversion, ''), coalesce(pg_database_collation_actual_version(oid), '')
  FROM pg_database
  WHERE datallowconn AND datcollversion IS DISTINCT FROM pg_database_collation_actual_version(oid)"); then
  echo "collation check: could not read the databases; trying again at the next start" >&2
  exit 0
fi

while IFS='|' read -r db recorded actual; do
  [ -n "$db" ] || continue
  echo "collation check: $db was sorted by the C library's rules $recorded, this one has $actual: rebuilding its indexes"
  started=$SECONDS
  # Every index outside PostgreSQL's own schemas (theirs sort by fixed rules). Errors go to `errors`, the rest away.
  if ! errors=$(psql -X -q -d "$db" 2>&1 >/dev/null <<'SQL'
SELECT format('REINDEX INDEX %s', i.indexrelid::regclass)
FROM pg_index i
JOIN pg_class c ON c.oid = i.indexrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname !~ '^pg_(toast|temp_)'
ORDER BY c.relname
\gexec
SQL
  ); then
    echo "collation check: could not reach $db; trying again at the next start" >&2
    continue
  fi
  if grep -q 'ERROR:' <<<"$errors"; then
    grep 'ERROR:' <<<"$errors" >&2
    echo "collation check: $db keeps version $recorded: an index could not be rebuilt; trying again at the next start" >&2
    continue
  fi
  if psql -X -q -v ON_ERROR_STOP=1 -d "$db" <<'SQL'
SELECT format('ALTER DATABASE %I REFRESH COLLATION VERSION', current_database())
\gexec
SQL
  then
    echo "collation check: $db rebuilt in $((SECONDS - started)) s, now recorded as $actual"
  else
    echo "collation check: could not record $db's new version; trying again at the next start" >&2
  fi
done <<<"$stale"
exit 0

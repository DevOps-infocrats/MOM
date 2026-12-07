# Workboard PostgreSQL schema backup

Generated from a newly migrated database with pg_dump (PostgreSQL) 18.4. Includes schema and Django migration bookkeeping only. No real workspace data, user accounts, password hashes, or connector tokens are included.

Restore to a **new, empty database** with a compatible PostgreSQL client. Point Workboard at the new database before running the final two commands:

```sh
psql -X -v ON_ERROR_STOP=1 --single-transaction -d your_empty_database -f database/backups/workboard_schema.sql
python backend/manage.py migrate --check
python backend/manage.py seed_workboard --email admin@example.com
```

If your checkout has newer migrations, run `python backend/manage.py migrate` to apply them. Keep live database backups outside Git.

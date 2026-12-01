# Database setup

The portal uses PostgreSQL. Copy `.env.example` to `.env`, enter the local connection values, then run `python database/scripts/create_database.py` to create the configured database if needed.

Schema migrations are owned by Django apps, not collected into an unrelated SQL directory. Authentication migrations are stored at `backend/apps/authentication/migrations/`; future modules will have their own app-level `migrations/` directories. Apply them with `python backend/manage.py migrate`.

The database bootstrap script only creates the named database. It never drops or resets an existing database.

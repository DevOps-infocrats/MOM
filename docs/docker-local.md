# Run Workboard with Docker Compose locally

This configuration is for development on your own computer. It runs Django/Daphne, PostgreSQL, Redis, and the built React frontend; only Nginx is published, on loopback. It does not replace your current Windows servers or database. Production needs a separate deployment with HTTPS, `DEBUG=False`, managed secrets, backups, and an appropriate email service.

1. Install and start [Docker Desktop](https://docs.docker.com/desktop/setup/install/windows-install/) on Windows, or use Docker Engine with Compose v2 on Linux.
2. Copy `.env.docker.example` to `.env.docker`. Set `SECRET_KEY` and `WORKBOARD_DB_PASSWORD` to different strong random values from your password manager. The file is ignored by Git and excluded from builds.
3. From the project root run:

   ```powershell
   docker compose --env-file .env.docker config --quiet
   docker compose --env-file .env.docker up --build -d
   docker compose --env-file .env.docker ps
   ```

4. Open **http://localhost:8080**. For a quick health check open **http://localhost:8080/api/v1/health/**. If you change `WORKBOARD_PORT`, use the new port and update any OAuth callback URLs in `.env.docker` and the provider portal.
5. Register in the app. To create a local demo admin instead, run `docker compose --env-file .env.docker exec api python manage.py seed_auth_user`. Keep the generated password private.
6. View startup issues with `docker compose --env-file .env.docker logs api web`. Use `docker compose --env-file .env.docker down` to stop containers while retaining the database and attachments.

The Compose database is initially empty and stored in its own named volume. Nothing migrates the existing Windows database into it. Add provider credentials separately in `.env.docker`, register the Docker callback addresses, and recreate the API container after changes. If a provider requires HTTPS, configure a suitable HTTPS deployment and callback rather than trying to use this loopback setup.

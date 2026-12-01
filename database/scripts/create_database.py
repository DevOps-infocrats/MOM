"""Create the configured local PostgreSQL database when it does not exist."""
from pathlib import Path

import environ
import psycopg
from psycopg import sql

ROOT = Path(__file__).resolve().parents[2]
env = environ.Env()
env.read_env(ROOT / ".env")
name = env("DB_NAME", default="portal_db")
params = {
    "dbname": "postgres",
    "user": env("DB_USER", default="postgres"),
    "password": env("DB_PASSWORD", default=""),
    "host": env("DB_HOST", default="127.0.0.1"),
    "port": env.int("DB_PORT", default=5432),
    "connect_timeout": 5,
}

with psycopg.connect(**params, autocommit=True) as connection:
    exists = connection.execute("SELECT 1 FROM pg_database WHERE datname = %s", (name,)).fetchone()
    if not exists:
        connection.execute(sql.SQL("CREATE DATABASE {} ENCODING 'UTF8'").format(sql.Identifier(name)))
print("Configured PostgreSQL database is ready.")

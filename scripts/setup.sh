#!/bin/bash
# First-time setup: packages, database, tables, demo data. Safe to run again.
set -e
cd "$(dirname "$0")/.."

echo "Installing packages"
npm install

echo "Starting PostgreSQL"
docker ps --format '{{.Names}}' | grep -qx xrules-postgres || docker compose up -d postgres
until docker exec xrules-postgres pg_isready -U xrules -d xrulesdb >/dev/null 2>&1; do sleep 1; done

# Prisma reads the address of the database from here
[ -f apps/xrules-backend/.env ] || cp apps/xrules-backend/.env.example apps/xrules-backend/.env

echo "Making the tables"
npm run db:setup

echo "Adding the demo data"
npm run db:seed

echo
echo "Ready. Start everything with ./scripts/dev.sh"

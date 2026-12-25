#!/bin/sh
set -e

# Allow docker stop to cleanly abort during init phase
trap 'echo "Aborting init"; exit 1' SIGTERM SIGINT

# Default port values
export BACKEND_PORT="${BACKEND_PORT:-3331}"
export FRONTEND_PORT="${FRONTEND_PORT:-3330}"
export CLIENT_MAX_BODY_SIZE="${CLIENT_MAX_BODY_SIZE:-10m}"

# Create nginx subdirectories in tmpfs mounts
mkdir -p /var/lib/nginx/logs /var/lib/nginx/tmp

# Substitute environment variables in nginx config
envsubst '${BACKEND_PORT} ${FRONTEND_PORT} ${CLIENT_MAX_BODY_SIZE}' < /etc/nginx/nginx.conf.template > /tmp/nginx.conf

# Validate nginx config
nginx -t -c /tmp/nginx.conf || { echo "❌ nginx config validation failed"; exit 1; }

# Ensure data directories exist
mkdir -p /app/data /app/logs /app/backups

# Create the config with new keys on the first start. Stops here if the config directory or file
# cannot be made owner-only, except on a mounted /app/config, whose permissions the host sets.
cd /app && bun scripts/bootstrap-config.ts

# Run database migrations (with retry for transient failures). db:migrate takes its own
# consistent VACUUM INTO backup before it applies anything, only when migrations are pending, and
# keeps that backup plus the four newest older ones; the entrypoint no longer copies the database
# on every start.
MAX_RETRIES=3
RETRY=0
until cd /app && bun run db:migrate; do
    RETRY=$((RETRY + 1))
    if [ "$RETRY" -ge "$MAX_RETRIES" ]; then
        echo "❌ Migration failed after $MAX_RETRIES attempts. Refusing to start with mismatched schema."
        echo "   Manual intervention required: docker exec <container> bun run db:migrate"
        exit 1
    fi
    echo "⚠ Migration attempt $RETRY/$MAX_RETRIES failed, retrying in 2s..."
    sleep 2
done

# Seed database on first run
if [ ! -f /app/data/.seeded ]; then
    echo "Seeding database..."
    if cd /app && bun run --cwd backend db:seed; then
        touch /app/data/.seeded
        echo "Database seeded successfully"
    else
        echo "⚠ WARNING: Database seed failed. Default accounts may not exist."
        echo "  Re-run seed manually: docker exec <container> bun run --cwd backend db:seed"
    fi
fi

# Start supervisord (manages nginx + backend)
exec supervisord -c /etc/supervisord.conf

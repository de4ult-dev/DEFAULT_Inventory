# DEFAULT_Inventory
## Required environment variables

Copy `.env.example` to `.env`. `JWT_SECRET` and `JWT_REFRESH_SECRET` are required and must be different. The server exits at startup if they are missing. `JWT_ACCESS_SECRET` is no longer used (access tokens use `JWT_SECRET`).

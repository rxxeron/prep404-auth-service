# Prep404 Auth, Onboarding & Support Service (`prep404-auth-service`)

Standalone Prep404 microservice running on port `4041` behind `prep404-gateway` (`:4040`).

## Local Development
```bash
cp .env.example .env
npm install
npm run dev
```

## Production Build & Docker
```bash
npm run build
docker build -t prep404-auth-service:latest .
```

## Health Check
`GET http://localhost:4041/health`

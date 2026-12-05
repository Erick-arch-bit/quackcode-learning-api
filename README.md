# quackcode-learning-api

Servicio independiente de aprendizaje, evaluación declarativa y progreso. Usa Bun, Elysia, PostgreSQL e introspección HTTP contra Auth API.

## Funciones

- Catálogo, inscripción, ruta de unidades/lecciones con bloqueo y teoría.
- Intentos para ocho tipos de pregunta, respuestas, puntuación, vidas, XP y repaso.
- Progreso, estadísticas, apuntes, conceptos y logros.
- Administración protegida por rol.
- `/health` y `/ready` para monitorización.

Las rutas funcionales usan el prefijo `/v1`. La ruta de catálogo es `GET /v1/courses`; inscripción es `POST /v1/courses/:id/enroll`; la ruta del curso es `GET /v1/courses/:id/units`.

## Desarrollo

Configura `DATABASE_URL`, `AUTH_INTERNAL_URL` y `SERVICE_SECRET`. Learning y Auth deben usar el mismo secreto interno. `AUTH_INTERNAL_URL` es la URL base de Auth y no debe incluir `/v1`. Aplica migraciones y semillas con `quackcode-database`, luego ejecuta:

```sh
bun install --frozen-lockfile
bun run typecheck
bun test
bun run start
```

Las pruebas requieren una base de datos desechable con las migraciones aplicadas.

## Railway

El repositorio incluye `Dockerfile` y `railway.toml`; Railway verifica `/ready`. Configura `DATABASE_URL` con el rol runtime de Learning, `AUTH_INTERNAL_URL` usando la red privada de Auth y `SERVICE_SECRET` como variable privada. Mantén pública solo la URL HTTPS que consumirá Flutter.

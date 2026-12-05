# quackcode-learning-api
Proyecto independiente por implementar.
## Stack
Bun / Elysia / TypeScript
## Estructura objetivo
src/modules/{courses,units,lessons,questions,attempts,progress,gamification,review,notes,concepts,achievements,admin}; src/{config,db,middleware,clients}; tests/; Dockerfile; package.json
## Verificación
bun test; bun run typecheck; bun run start
## Responsabilidad
Implementar contenido, evaluación declarativa y transacciones; introspección Auth por HTTP. Solo esquema learning. No importar Auth.
Consultar contratos en ../docs durante planificación; copiarlos localmente al separar repositorios. Los comandos son objetivos posteriores a la implementación, no se han ejecutado.

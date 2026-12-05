# Agente de quackcode-learning-api
Trabajar solo en este repositorio. Leer README y contratos globales. Implementar contenido, evaluación declarativa y transacciones; introspección Auth por HTTP. Solo esquema learning. No importar Auth.
Estructura objetivo: src/modules/{courses,units,lessons,questions,attempts,progress,gamification,review,notes,concepts,achievements,admin}; src/{config,db,middleware,clients}; tests/; Dockerfile; package.json
Verificar: bun test; bun run typecheck; bun run start. No declarar pruebas ejecutadas si no existen. Crear lockfile y configuración propios. No compartir imports con otros repositorios. Registrar cambios de contrato y probar integración por HTTP o SQL según corresponda.

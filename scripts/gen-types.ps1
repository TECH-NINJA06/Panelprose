Set-Location "$PSScriptRoot\..\reader"
npx openapi-typescript http://127.0.0.1:8000/openapi.json -o src/lib/api-types.ts
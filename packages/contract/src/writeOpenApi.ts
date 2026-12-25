import { writeFileSync } from 'fs';
import { resolve } from 'path';
import { API_VERSION, contract, renderOpenApi } from './index';

writeFileSync(resolve(__dirname, '..', 'openapi.json'), renderOpenApi(contract, API_VERSION));

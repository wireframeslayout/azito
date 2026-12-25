import { writeFileSync } from 'fs';
import { resolve } from 'path';
import { API_VERSION, contract, renderOpenApi, webSockets } from './index';

writeFileSync(resolve(__dirname, '..', 'openapi.json'), renderOpenApi(contract, API_VERSION, webSockets));

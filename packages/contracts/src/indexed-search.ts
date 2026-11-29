import {z} from 'zod';
export const indexedSearchQuery=z.object({kind:z.enum(['tickets','tenants','properties']),q:z.string().trim().max(300).default('')}).strict();
export type IndexedSearchKind=z.infer<typeof indexedSearchQuery>['kind'];
export type IndexedSearchResult={ids:string[]|null;truncated:boolean;totalAtLeast:number};

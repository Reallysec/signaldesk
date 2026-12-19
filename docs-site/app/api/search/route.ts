import { source } from '@/lib/source';
import { createFromSource } from 'fumadocs-core/search/server';

export const revalidate = false;

// 不指定 language：默认的多语言模式按 Unicode 词边界切分，中英共用一个索引。
// 写死 'english' 时中文整段不切词，搜「限流」直接 No results。
// 脚手架的默认值对中文文档是坏的，不要改回去。
export const { staticGET: GET } = createFromSource(source);

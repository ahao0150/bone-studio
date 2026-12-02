import * as base from '@pixi-spine/base';
import * as spine38 from '@pixi-spine/runtime-3.8';
import * as spine41 from 'spine-core-41';
import * as spine42 from '@esotericsoftware/spine-core';
import * as spine43 from 'spine-core-43';
import { legacySpineModule } from '../core/import/spineRuntime';
import type { SpineVersion } from '../core/import/spineSource';

const modules: Record<SpineVersion, Record<string, unknown>> = {
  '3.8': legacySpineModule(spine38, base),
  '4.0': spine41, '4.1': spine41, '4.2': spine42, '4.3': spine43,
};

export function nodeSpineModule(version: SpineVersion) { return modules[version]; }

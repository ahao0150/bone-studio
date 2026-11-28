import { describe, expect, it } from 'vitest';
import { validateFileBaseName, validateWorkspaceProjectName } from '../src/ui/PromptDialog';

describe('PromptDialog validators', () => {
  it('validates workspace project names matching cleanProjectName rules', () => {
    expect(validateWorkspaceProjectName('hero_v1-copy')).toBeNull();
    expect(validateWorkspaceProjectName('  hero.02  ')).toBeNull();
    expect(validateWorkspaceProjectName('')).not.toBeNull();
    expect(validateWorkspaceProjectName('   ')).not.toBeNull();
    expect(validateWorkspaceProjectName('.hidden')).not.toBeNull();
    expect(validateWorkspaceProjectName('hero.')).not.toBeNull();
    expect(validateWorkspaceProjectName('hero ')).toBeNull();
    expect(validateWorkspaceProjectName('bad/name')).not.toBeNull();
    expect(validateWorkspaceProjectName('中文名')).not.toBeNull();
    expect(validateWorkspaceProjectName('a'.repeat(121))).not.toBeNull();
  });

  it('validates file base names for Save As', () => {
    expect(validateFileBaseName('my-project_1')).toBeNull();
    expect(validateFileBaseName('角色_动画')).toBeNull();
    expect(validateFileBaseName('')).not.toBeNull();
    expect(validateFileBaseName('bad/name')).not.toBeNull();
    expect(validateFileBaseName('bad:name')).not.toBeNull();
    expect(validateFileBaseName('bad*name')).not.toBeNull();
    expect(validateFileBaseName('trailing.')).not.toBeNull();
    expect(validateFileBaseName('a'.repeat(121))).not.toBeNull();
  });
});

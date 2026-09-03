import {
  ACTIVE_CRITIC_PROMPT_KEY,
  ACTIVE_NECESSITY_PROMPT_KEY,
  PROMPT_REGISTRY,
  getPromptDefinition,
  promptAttribution,
} from './prompt-registry';

describe('prompt-registry', () => {
  it('has stable hashes for registered prompts', () => {
    for (const key of Object.keys(PROMPT_REGISTRY)) {
      const def = getPromptDefinition(key);
      expect(def.hash).toHaveLength(16);
      expect(promptAttribution(key).promptHash).toBe(def.hash);
    }
  });

  it('exposes active keys for narrative and critic', () => {
    expect(getPromptDefinition(ACTIVE_NECESSITY_PROMPT_KEY).purpose).toBe(
      'necessity_narrative',
    );
    expect(getPromptDefinition(ACTIVE_CRITIC_PROMPT_KEY).purpose).toBe(
      'narrative_critic',
    );
  });
});

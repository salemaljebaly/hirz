import { issuing } from "../credentials";
import { orNone, ProviderError } from "../http";
import type { GitHubApp } from "../services/github";
import { named } from "../sync";

export const githubDynamic = issuing<GitHubApp, "github">("github", {
  issuer: (service, { repositories, permissions }) => ({
    async issue() {
      const { token, expires_at } = await service.tokenFor({
        permissions,
        ...(repositories.length && { repositories }),
      });
      return { fields: { token }, handle: { token }, until: new Date(expires_at) };
    },
    async remove({ handle }) {
      if (!handle) return false;
      await orNone(service.endToken(String(handle.token))).catch((error) => {
        // A token that has ended is not let in to end itself.
        if (!(error instanceof ProviderError && error.status === 401)) throw error;
      });
    },
  }),
  choices: {
    repositories: async (service) =>
      named(
        (await service.all<{ name: string }>("/installation/repositories", "repositories")).map(({ name }) => name),
      ),
  },
});

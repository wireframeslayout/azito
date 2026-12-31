export const repositoryLabel = (repository: { owner: string | null; repoName: string | null; url: string | null; provider: string }): string => (
  repository.owner && repository.repoName ? `${repository.owner}/${repository.repoName}` : repository.url ?? repository.provider
);

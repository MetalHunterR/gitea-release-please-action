// Copyright 2023 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     https://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import * as core from '@actions/core';
import {Gitea, Manifest, CreatedRelease, PullRequest, VERSION} from 'release-please';

const DEFAULT_CONFIG_FILE = 'release-please-config.json';
const DEFAULT_MANIFEST_FILE = '.release-please-manifest.json';
const GITHUB_SERVER_URL = 'https://github.com';

interface ChangelogSection {
  type: string;
  section: string;
  hidden?: boolean;
}

// The sections release-please uses when none are configured. Configuring any
// section replaces the whole list, so `changelog-sections` is added to these.
const DEFAULT_CHANGELOG_SECTIONS: ChangelogSection[] = [
  {type: 'feat', section: 'Features'},
  {type: 'feature', section: 'Features'},
  {type: 'fix', section: 'Bug Fixes'},
  {type: 'perf', section: 'Performance Improvements'},
  {type: 'revert', section: 'Reverts'},
  {type: 'docs', section: 'Documentation', hidden: true},
  {type: 'style', section: 'Styles', hidden: true},
  {type: 'chore', section: 'Miscellaneous Chores', hidden: true},
  {type: 'refactor', section: 'Code Refactoring', hidden: true},
  {type: 'test', section: 'Tests', hidden: true},
  {type: 'build', section: 'Build System', hidden: true},
  {type: 'ci', section: 'Continuous Integration', hidden: true},
];

interface ActionInputs {
  token: string;
  repoUrl: string;
  releaseType?: string;
  path?: string;
  giteaUrl: string;
  configFile?: string;
  manifestFile?: string;
  cloneDepth?: number;
  gitAuthorName?: string;
  gitAuthorEmail?: string;
  targetBranch?: string;
  skipGitHubRelease?: boolean;
  skipGitHubPullRequest?: boolean;
  skipLabeling?: boolean;
  fork?: boolean;
  includeComponentInTag?: boolean;
  changelogHost: string;
  versioningStrategy?: string;
  releaseAs?: string;
  changelogSections: ChangelogSection[];
}

function parseInputs(): ActionInputs {
  const giteaUrl = (
    core.getInput('gitea-url') ||
    process.env.GITHUB_SERVER_URL ||
    process.env.GITEA_SERVER_URL ||
    ''
  ).replace(/\/+$/, '');
  if (!giteaUrl) {
    throw new Error(
      'Unable to determine the Gitea server URL: set the `gitea-url` input'
    );
  }
  const cloneDepth = getOptionalInput('clone-depth');
  const inputs: ActionInputs = {
    token: core.getInput('token', {required: true}),
    releaseType: getOptionalInput('release-type'),
    path: getOptionalInput('path'),
    repoUrl: core.getInput('repo-url') || process.env.GITHUB_REPOSITORY || '',
    targetBranch: getOptionalInput('target-branch'),
    configFile: core.getInput('config-file') || DEFAULT_CONFIG_FILE,
    manifestFile: core.getInput('manifest-file') || DEFAULT_MANIFEST_FILE,
    giteaUrl,
    cloneDepth: cloneDepth ? parseInt(cloneDepth, 10) : undefined,
    gitAuthorName: getOptionalInput('git-author-name'),
    gitAuthorEmail: getOptionalInput('git-author-email'),
    skipGitHubRelease: getOptionalBooleanInput('skip-github-release'),
    skipGitHubPullRequest: getOptionalBooleanInput('skip-github-pull-request'),
    skipLabeling: getOptionalBooleanInput('skip-labeling'),
    fork: getOptionalBooleanInput('fork'),
    includeComponentInTag: getOptionalBooleanInput('include-component-in-tag'),
    changelogHost: core.getInput('changelog-host') || giteaUrl,
    versioningStrategy: getOptionalInput('versioning-strategy'),
    releaseAs: getOptionalInput('release-as'),
    changelogSections: parseChangelogSections(
      core.getInput('changelog-sections')
    ),
  };
  return inputs;
}

function getOptionalInput(name: string): string | undefined {
  return core.getInput(name) || undefined;
}

function getOptionalBooleanInput(name: string): boolean | undefined {
  const val = core.getInput(name);
  if (val === '' || val === undefined) {
    return undefined;
  }
  return core.getBooleanInput(name);
}

/**
 * Parse the `changelog-sections` input: one `type: Section title` per line.
 * Blank lines and lines starting with `#` are ignored.
 */
function parseChangelogSections(input: string): ChangelogSection[] {
  return input
    .split('\n')
    .map(line => line.trim())
    .filter(line => line && !line.startsWith('#'))
    .map(line => {
      const match = line.match(/^([\w-]+)\s*:\s*(\S.*)$/);
      if (!match) {
        throw new Error(
          `Invalid changelog-sections line "${line}": expected "type: Section title"`
        );
      }
      // release-please matches commit types in lower case
      return {type: match[1].toLowerCase(), section: match[2]};
    });
}

/**
 * Add sections to a base list, replacing entries for the same commit type.
 */
function mergeChangelogSections(
  extra: ChangelogSection[],
  base: ChangelogSection[] = DEFAULT_CHANGELOG_SECTIONS
): ChangelogSection[] {
  const byType = new Map(base.map(section => [section.type, section]));
  for (const section of extra) {
    byType.set(section.type, section);
  }
  return [...byType.values()];
}

function loadOrBuildManifest(
  github: Gitea,
  inputs: ActionInputs
): Promise<Manifest> {
  if (inputs.releaseType) {
    core.debug('Building manifest from config');
    return Manifest.fromConfig(
      github,
      github.repository.defaultBranch,
      {
        releaseType: inputs.releaseType,
        includeComponentInTag: inputs.includeComponentInTag,
        changelogHost: inputs.changelogHost,
        versioning: inputs.versioningStrategy,
        releaseAs: inputs.releaseAs,
        // leave unset without the input: some release types have own defaults
        ...(inputs.changelogSections.length > 0 && {
          changelogSections: mergeChangelogSections(inputs.changelogSections),
        }),
      },
      {
        fork: inputs.fork,
        skipLabeling: inputs.skipLabeling,
      },
      inputs.path
    );
  }
  const manifestOverrides = inputs.fork || inputs.skipLabeling
    ? {
        fork: inputs.fork,
        skipLabeling: inputs.skipLabeling,
      }
    : {};
  core.debug('Loading manifest from config file');
  return Manifest.fromManifest(
    github,
    github.repository.defaultBranch,
    inputs.configFile,
    inputs.manifestFile,
    manifestOverrides
  ).then(manifest => {
    // An explicit `changelog-host` input overrides every path. Otherwise
    // point changelog links at the Gitea server unless a path configures
    // its own (non-GitHub) changelog host.
    const explicitHost = !!getOptionalInput('changelog-host');
    for (const path in manifest.repositoryConfig) {
      const config = manifest.repositoryConfig[path];
      if (inputs.changelogSections.length > 0) {
        config.changelogSections = mergeChangelogSections(
          inputs.changelogSections,
          config.changelogSections
        );
      }
      if (
        explicitHost ||
        !config.changelogHost ||
        config.changelogHost === GITHUB_SERVER_URL
      ) {
        core.debug(`Setting changelogHost for ${path} to: ${inputs.changelogHost}`);
        config.changelogHost = inputs.changelogHost;
      }
    }
    return manifest;
  });
}

export async function main(fetchOverride?: any) {
  core.info(`Running release-please version: ${VERSION}`)
  const inputs = parseInputs();
  const github = await getGiteaInstance(inputs, fetchOverride);

  if (!inputs.skipGitHubRelease) {
    const manifest = await loadOrBuildManifest(github, inputs);
    core.debug('Creating releases');
    outputReleases(await manifest.createReleases());
  }

  if (!inputs.skipGitHubPullRequest) {
    const manifest = await loadOrBuildManifest(github, inputs);
    core.debug('Creating pull requests');
    outputPRs(await manifest.createPullRequests());
  }
}

function getGiteaInstance(inputs: ActionInputs, fetchOverride?: any): Promise<Gitea> {
  const [owner, repo] = inputs.repoUrl.split('/');
  if (inputs.fork) {
    core.warning('The `fork` input is not supported on Gitea and is ignored');
  }
  return Gitea.create({
    owner,
    repo,
    apiUrl: inputs.giteaUrl,
    token: inputs.token,
    defaultBranch: inputs.targetBranch,
    cloneDepth: inputs.cloneDepth,
    gitAuthorName: inputs.gitAuthorName,
    gitAuthorEmail: inputs.gitAuthorEmail,
    fetch: fetchOverride,
  });
}

function setPathOutput(path: string, key: string, value: string | boolean) {
  if (path === '.') {
    core.setOutput(key, value);
  } else {
    core.setOutput(`${path}--${key}`, value);
  }
}

function outputReleases(releases: (CreatedRelease | undefined)[]) {
  releases = releases.filter(release => release !== undefined);
  const pathsReleased = [];
  core.setOutput('releases_created', releases.length > 0);
  if (releases.length) {
    for (const release of releases) {
      if (!release) {
        continue;
      }
      const path = release.path || '.';
      if (path) {
        pathsReleased.push(path);
        // If the special root release is set (representing project root)
        // and this is explicitly a manifest release, set the release_created boolean.
        setPathOutput(path, 'release_created', true);
      }
      for (const [rawKey, value] of Object.entries(release)) {
        let key = rawKey;
        // Historically tagName was output as tag_name, keep this
        // consistent to avoid breaking change:
        if (key === 'tagName') key = 'tag_name';
        if (key === 'uploadUrl') key = 'upload_url';
        if (key === 'notes') key = 'body';
        if (key === 'url') key = 'html_url';
        setPathOutput(path, key, value);
      }
    }
  }
  // Paths of all releases that were created, so that they can be passed
  // to matrix in next step:
  core.setOutput('paths_released', JSON.stringify(pathsReleased));
}

function outputPRs(prs: (PullRequest | undefined)[]) {
  prs = prs.filter(pr => pr !== undefined);
  core.setOutput('prs_created', prs.length > 0);
  if (prs.length) {
    core.setOutput('pr', prs[0]);
    core.setOutput('prs', JSON.stringify(prs));
  }
}

if (require.main === module) {
  main().catch(err => {
    core.setFailed(`release-please failed: ${err.message}`)
  })
}

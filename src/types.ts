export type OutputFormat = "table" | "json" | "markdown";

export interface ReactionSummary {
  total_count?: number;
  "+1"?: number;
  "-1"?: number;
  laugh?: number;
  hooray?: number;
  confused?: number;
  heart?: number;
  rocket?: number;
  eyes?: number;
}

export interface GitHubUser {
  login: string;
  type?: string;
}

export interface GitHubLabel {
  name: string;
}

export interface GitHubNotification {
  id: string;
  unread: boolean;
  reason: string;
  updated_at: string;
  last_read_at: string | null;
  subject: {
    title: string;
    url: string | null;
    latest_comment_url: string | null;
    type: string;
  };
  repository: {
    full_name: string;
    private: boolean;
  };
  url: string;
}

export interface RankedNotification {
  id: string;
  repo: string;
  type: string;
  reason: string;
  title: string;
  unread: boolean;
  updatedAt: string;
  ageHours: number;
  priorityScore: number;
  isBot: boolean;
  webUrl: string;
  apiUrl: string | null;
}

export interface GitHubIssueItem {
  id: number;
  number: number;
  title: string;
  html_url: string;
  state: string;
  created_at: string;
  updated_at: string;
  comments: number;
  user: GitHubUser | null;
  assignee: GitHubUser | null;
  assignees?: GitHubUser[];
  labels: Array<GitHubLabel | string>;
  reactions?: ReactionSummary;
  pull_request?: { url: string };
  draft?: boolean;
  repository_url?: string;
}

export interface RadarItem {
  repo: string;
  number: number;
  kind: "issue" | "pr";
  title: string;
  author: string;
  assignees: string[];
  labels: string[];
  reactions: number;
  comments: number;
  staleDays: number;
  priorityScore: number;
  updatedAt: string;
  url: string;
}

export interface GitHubComment {
  id: number;
  html_url: string;
  body: string;
  created_at: string;
  updated_at: string;
  author_association: string;
  user: GitHubUser | null;
  reactions?: ReactionSummary;
}

export interface RankedComment {
  id: number;
  author: string;
  association: string;
  createdAt: string;
  url: string;
  score: number;
  plusOne: number;
  heart: number;
  rocket: number;
  hooray: number;
  minusOne: number;
  hasCodeBlock: boolean;
  excerpt: string;
  body: string;
}

export interface RateLimitInfo {
  limit: number;
  remaining: number;
  resetAt: number;
}

export interface CacheEntry<T = unknown> {
  etag: string | null;
  link?: string | null;
  storedAt: number;
  data: T;
}

export interface IssueTarget {
  owner: string;
  repo: string;
  number: number;
}

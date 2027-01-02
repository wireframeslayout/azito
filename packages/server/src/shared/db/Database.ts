import Database from 'better-sqlite3';
import type { SecretFileGuard } from '../os/secretFileGuard';

import { completeOlderRows } from './completeOlderRows';
import * as m001 from './migrations/001_initial_schema';
import * as m002 from './migrations/002_legacy_migrations';
import * as m003 from './migrations/003_seed_defaults';
import * as m004 from './migrations/004_project_sidekick_prompt';
import * as m005 from './migrations/005_model_restructure';
import * as m006 from './migrations/006_task_orchestrator';
import * as m007 from './migrations/007_repository_provider';
import * as m008 from './migrations/008_fix_gitlab_repos';
import * as m009 from './migrations/009_storage_settings';
import * as m010 from './migrations/010_plan_approval';
import * as m011 from './migrations/011_push_subscriptions';
import * as m012 from './migrations/012_task_git_info';
import * as m013 from './migrations/013_project_icon_color';
import * as m014 from './migrations/014_task_worktree';
import * as m015 from './migrations/015_sidekick_max_concurrency';
import * as m016 from './migrations/016_structured_prompts';
import * as m017 from './migrations/017_pending_questions';
import * as m018 from './migrations/018_questions_json_prompt';
import * as m019 from './migrations/019_plan_in_implementing_prompt';
import * as m020 from './migrations/020_project_slug';
import * as m021 from './migrations/021_agent_servers';
import * as m022 from './migrations/022_agent_bootstrap';
import * as m023 from './migrations/023_worker_extra_args';
import * as m024 from './migrations/024_subagent_config';
import * as m025 from './migrations/025_inject_prompt_modules';
import * as m026 from './migrations/026_task_target_branch';
import * as m027 from './migrations/027_pushing_target_branch';
import * as m028 from './migrations/028_deduplicate_project_windows';
import * as m029 from './migrations/029_task_summary';
import * as m030 from './migrations/030_agent_session_id';
import * as m031 from './migrations/031_task_skip_pr';
import * as m032 from './migrations/032_task_working_directory';
import * as m033 from './migrations/033_pushing_prompt_skip_pr';
import * as m034 from './migrations/034_task_multi_window';
import * as m035 from './migrations/035_unified_windows';
import * as m036 from './migrations/036_remove_sidekick_legacy';
import * as m037 from './migrations/037_worker_profile_split';
import * as m038 from './migrations/038_rename_sidekicks_to_operations';
import * as m039 from './migrations/039_export_edited_phase_prompts';
import * as m040 from './migrations/040_operation_phase_config';
import * as m041 from './migrations/041_sidekick_tags';
import * as m042 from './migrations/042_units';
import * as m043 from './migrations/043_agent_turns';
import * as m044 from './migrations/044_agent_watches';
import * as m045 from './migrations/045_server_mux_runtime';
import * as m046 from './migrations/046_remove_orchestrator_mode';
import * as m047 from './migrations/047_task_current_phase';
import * as m048 from './migrations/048_unit_type_column';
import * as m049 from './migrations/049_worker_runtime';
import * as m050 from './migrations/050_window_supervised';
import * as m051 from './migrations/051_resource_guard_settings';
import * as m052 from './migrations/052_project_secrets';
import * as m053 from './migrations/053_browser_tab_snapshots';
import * as m054 from './migrations/054_ssh_host_fingerprint';
import * as m055 from './migrations/055_reduce_worker_execution_mode';
import * as m056 from './migrations/056_drop_windows_supervised';
import * as m057 from './migrations/057_push_subscription_lang';
import * as m058 from './migrations/058_disable_ssh_servers';
import * as m059 from './migrations/059_input_trust_and_exec_gate';
import * as m060 from './migrations/060_authz_foundation';
import * as m061 from './migrations/061_isolation_profile';
import * as m062 from './migrations/062_isolation_report_split';
import * as m063 from './migrations/063_window_sleep';
import * as m064 from './migrations/064_distribution_state';
import * as m065 from './migrations/065_project_server_distribute_code';
import * as m066 from './migrations/066_project_server_distribution_repository';
import * as m067 from './migrations/067_task_distribution_repository';
import * as m068 from './migrations/068_merge_duplicate_window_rows';
import * as m069 from './migrations/069_window_mux_ref';
import * as m070 from './migrations/070_supervisor_launch_pane_ref_and_watch_normalize';
import * as m071 from './migrations/071_agent_watches_window_id';
import * as m072 from './migrations/072_fix_herdr_mux_ref_kind';
import * as m073 from './migrations/073_restore_tmux_mux_ref_kind';
import * as m074 from './migrations/074_herdr_navigation_lock';
import * as m075 from './migrations/075_remove_herdr_remnants';
import * as m076 from './migrations/076_pending_follow_up';
import * as m077 from './migrations/077_server_default_mux';
import * as m078 from './migrations/078_normalize_misao_tmux_target';
import * as m079 from './migrations/079_merge_duplicate_local_servers';
import * as m080 from './migrations/080_server_host_profile';
import * as m081 from './migrations/081_window_label_source';
import * as m082 from './migrations/082_storage_settings_configured';
import * as m083 from './migrations/083_window_claude_config_dir';
import * as m089 from './migrations/089_file_upload_settings';
import * as m090 from './migrations/090_clients';
import * as m091 from './migrations/091_headless_sessions';
import * as m092 from './migrations/092_pending_requests';
import * as m093 from './migrations/093_runs';
import * as m094 from './migrations/094_wiki';
import * as m095 from './migrations/095_session_tokens';
import * as m096 from './migrations/096_pairing_codes';
import * as m098 from './migrations/098_session_cli';
import * as m099 from './migrations/099_push_subscription_client';
import * as m100 from './migrations/100_session_number';
import * as m101 from './migrations/101_conversation_messages';
import * as m102 from './migrations/102_threads';
import * as m103 from './migrations/103_execution_profiles';
import * as m104 from './migrations/104_session_title_source';
import * as m105 from './migrations/105_thread_archive';
import * as m106 from './migrations/106_conversation_messages_notified_via';
import * as m107 from './migrations/107_run_engine';
import * as m108 from './migrations/108_server_max_chats';
import * as m109 from './migrations/109_session_fork';
import * as m110 from './migrations/110_run_steps';
import * as m111 from './migrations/111_run_step_report';
import * as m112 from './migrations/112_session_windows';
import * as m113 from './migrations/113_run_step_message';
import * as m114 from './migrations/114_session_schedule_handoff';
import * as m115 from './migrations/115_window_claude_report';
import * as m116 from './migrations/116_thread_conversations';
import * as m117 from './migrations/117_thread_conversation_archive';
import * as m118 from './migrations/118_thread_references';
import * as m119 from './migrations/119_thread_notes';
import * as m120 from './migrations/120_actions';
import * as m121 from './migrations/121_held_answers';
import * as m122 from './migrations/122_run_step_choice';
import * as m123 from './migrations/123_answer_ids';
import * as m124 from './migrations/124_action_delivery';
import * as m125 from './migrations/125_session_create_request';
import * as m126 from './migrations/126_step_decision';
import * as m127 from './migrations/127_thread_reference_artifact';
import * as m128 from './migrations/128_approval_round';
import * as m129 from './migrations/129_read_only_steps';
import * as m130 from './migrations/130_cli_record_conversation';
import * as m131 from './migrations/131_workflow_start_request';
import * as m132 from './migrations/132_run_step_stop_pending';
import * as m133 from './migrations/133_automations';
import * as m134 from './migrations/134_run_items';
import * as m135 from './migrations/135_automation_fire_runs';
import * as m136 from './migrations/136_run_item_answers';
import * as m137 from './migrations/137_automation_approval';
import * as m138 from './migrations/138_batch_merge';
import * as m139 from './migrations/139_automation_issues';
import * as m140 from './migrations/140_automation_authors';
import * as m141 from './migrations/141_run_item_times';
import * as m142 from './migrations/142_run_step_push_check';
import * as m143 from './migrations/143_run_step_files';
import * as m144 from './migrations/144_automation_fire_worktree';
import * as m145 from './migrations/145_run_start_profile_reason_author';
import * as m146 from './migrations/146_subthread_creator';

// ─── Migration runner ───

interface Migration {
  version: number;
  description: string;
  up: (db: import('better-sqlite3').Database) => void;
}

// 084-088 are numbers the v0.13.0 RC (development branch) already applied with other meanings: a DB that ran an RC skips them as applied. The next migration here uses 089.
const migrations: Migration[] = [m001, m002, m003, m004, m005, m006, m007, m008, m009, m010, m011, m012, m013, m014, m015, m016, m017, m018, m019, m020, m021, m022, m023, m024, m025, m026, m027, m028, m029, m030, m031, m032, m033, m034, m035, m036, m037, m038, m039, m040, m041, m042, m043, m044, m045, m046, m047, m048, m049, m050, m051, m052, m053, m054, m055, m056, m057, m058, m059, m060, m061, m062, m063, m064, m065, m066, m067, m068, m069, m070, m071, m072, m073, m074, m075, m076, m077, m078, m079, m080, m081, m082, m083, m089, m090, m091, m092, m093, m094, m095, m096, m098, m099, m100, m101, m102, m103, m104, m105, m106, m107, m108, m109, m110, m111, m112, m113, m114, m115, m116, m117, m118, m119, m120, m121, m122, m123, m124, m125, m126, m127, m128, m129, m130, m131, m132, m133, m134, m135, m136, m137, m138, m139, m140, m141, m142, m143, m144, m145, m146];

// Migrations that rebuild a table referenced by other tables' FOREIGN KEY constraints (via
// RENAME + CREATE + copy + DROP) need `foreign_keys` off and `legacy_alter_table` on for the
// duration of the rebuild. Otherwise SQLite either auto-rewrites the referencing tables' FK
// clauses to the temporary table name (leaving a dangling reference once it's dropped) or
// fires the configured ON DELETE action against every row as soon as the original table is
// renamed away. Both pragmas are no-ops if toggled inside an active transaction, so they must
// be set before `db.transaction()` begins.
const MIGRATIONS_REQUIRING_TABLE_REBUILD = new Set([36, 37, 42, 46, 68, 102]);

export interface OpenDatabaseOptions {
  /**
   * The default mux of the `local` server seeded into a database this call creates (migration 003 seeds it before the
   * column exists, so it would otherwise be tmux). Applies only to a brand-new database; an existing one keeps what it has.
   */
  freshLocalDefaultMux?: 'tmux' | 'misao';
  /** Restricts the database file and its -wal / -shm to the owner. Required for a file database; an in-memory one has no file. */
  secretFileGuard?: SecretFileGuard;
}

/** Applies the migrations that are not applied yet; with `below`, only those of a lower version. */
export function applyMigrations(db: import('better-sqlite3').Database, options: OpenDatabaseOptions, below = Number.POSITIVE_INFINITY): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS _migrations (
      version INTEGER PRIMARY KEY,
      description TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);

  const applied = new Set(
    (db.prepare('SELECT version FROM _migrations').all() as Array<{ version: number }>)
      .map((r) => r.version),
  );

  const isFreshDatabase = applied.size === 0;
  const insertMigration = db.prepare('INSERT INTO _migrations (version, description) VALUES (?, ?)');

  for (const migration of migrations) {
    if (applied.has(migration.version) || migration.version >= below) continue;
    const needsTableRebuild = MIGRATIONS_REQUIRING_TABLE_REBUILD.has(migration.version);
    try {
      if (needsTableRebuild) {
        db.pragma('foreign_keys = OFF');
        db.pragma('legacy_alter_table = ON');
      }
      db.transaction(() => {
        migration.up(db);
        insertMigration.run(migration.version, migration.description);
      })();
      console.log(`Migration ${migration.version}: ${migration.description} ✓`);
    } catch (err) {
      console.error(`Migration ${migration.version} failed:`, err);
      throw err;
    } finally {
      if (needsTableRebuild) {
        db.pragma('legacy_alter_table = OFF');
        db.pragma('foreign_keys = ON');
      }
    }
  }

  // A new install starts at 100 MB like the file uploads; what an existing database holds (saved or not) is left alone.
  if (isFreshDatabase) db.prepare('UPDATE storage_settings SET max_file_size = ? WHERE id = 1').run(100 * 1024 * 1024);

  if (isFreshDatabase && options.freshLocalDefaultMux) {
    db.prepare("UPDATE servers SET default_mux = ? WHERE name = 'local' AND type = 'local'").run(options.freshLocalDefaultMux);
  }
}

// ─── Exports ───

export type SqliteDatabase = import('better-sqlite3').Database;

export function openDatabase(dbPath: string, options: OpenDatabaseOptions = {}): SqliteDatabase {
  const guard = dbPath === ':memory:' ? null : options.secretFileGuard;
  if (guard === undefined) throw new Error(`openDatabase(${dbPath}) needs a secretFileGuard for a file database`);
  // SQLite が -wal / -shm を作る前に、保護した空ファイルを置く（Windows。作られてから保護するまでの間に読まれない）。
  if (guard) for (const suffix of ['', '-wal', '-shm']) guard.prepareFile(`${dbPath}${suffix}`);
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  if (guard) {
    try {
      for (const suffix of ['', '-wal', '-shm']) guard.repairFile(`${dbPath}${suffix}`);
    } catch (err) {
      db.close();
      throw err;
    }
  }

  applyMigrations(db, options);
  completeOlderRows(db);
  return db;
}

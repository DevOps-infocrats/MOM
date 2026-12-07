"""Enforce cross-table project scope on PostgreSQL, not just in API forms."""
from django.db import migrations

UP = r"""
CREATE FUNCTION pp_guard_project_scope() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM hierarchy_space WHERE id=NEW.space_id AND workspace_id=NEW.workspace_id)
       OR NOT EXISTS (SELECT 1 FROM hierarchy_folder WHERE id=NEW.root_folder_id AND space_id=NEW.space_id AND parent_id IS NULL)
       OR NOT EXISTS (SELECT 1 FROM workspaces_workspacemembership WHERE id=NEW.owner_membership_id AND workspace_id=NEW.workspace_id) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Project owner, Space and top-level root must be in the same scope';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER pp_project_scope_write BEFORE INSERT OR UPDATE OF workspace_id, space_id, root_folder_id, owner_membership_id
ON project_planning_project FOR EACH ROW EXECUTE FUNCTION pp_guard_project_scope();

CREATE FUNCTION pp_guard_grant_scope() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM project_planning_project p
        JOIN workspaces_workspacemembership m ON m.workspace_id=p.workspace_id
        WHERE p.id=NEW.project_id AND m.id=NEW.membership_id
    ) THEN RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Project grant must use a membership in the same workspace'; END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER pp_grant_scope_write BEFORE INSERT OR UPDATE OF project_id, membership_id
ON project_planning_projectgrant FOR EACH ROW EXECUTE FUNCTION pp_guard_grant_scope();

CREATE FUNCTION pp_guard_list_scope() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE root uuid; expected_space uuid; anchor_found boolean;
BEGIN
    SELECT root_folder_id, space_id INTO root, expected_space FROM project_planning_project WHERE id=NEW.project_id;
    WITH RECURSIVE ancestors(id,parent_id) AS (
        SELECT f.id,f.parent_id
        FROM hierarchy_worklist wl JOIN hierarchy_folder f ON f.id=wl.folder_id
        WHERE wl.id=NEW.work_list_id AND wl.space_id=expected_space AND f.space_id=expected_space
        UNION
        SELECT f.id,f.parent_id FROM hierarchy_folder f JOIN ancestors a ON f.id=a.parent_id
        WHERE f.space_id=expected_space
    )
    SELECT EXISTS(SELECT 1 FROM ancestors WHERE id=root) INTO anchor_found;
    IF NOT anchor_found THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Project List must be inside its project root';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER pp_list_scope_write BEFORE INSERT OR UPDATE OF project_id, work_list_id
ON project_planning_projectlist FOR EACH ROW EXECUTE FUNCTION pp_guard_list_scope();
"""

DOWN = r"""
DROP TRIGGER pp_list_scope_write ON project_planning_projectlist;
DROP FUNCTION pp_guard_list_scope();
DROP TRIGGER pp_grant_scope_write ON project_planning_projectgrant;
DROP FUNCTION pp_guard_grant_scope();
DROP TRIGGER pp_project_scope_write ON project_planning_project;
DROP FUNCTION pp_guard_project_scope();
"""


def forward(apps, editor):
    if editor.connection.vendor == "postgresql":
        editor.execute(UP)


def reverse(apps, editor):
    if editor.connection.vendor == "postgresql":
        editor.execute(DOWN)


class Migration(migrations.Migration):
    dependencies = [("project_planning", "0001_initial")]
    operations = [migrations.RunPython(forward, reverse)]

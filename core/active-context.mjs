import path from 'node:path';
import { STUDY_ROOT, readJson, writeJsonAtomic } from './store.mjs';

const ACTIVE_CONTEXT_PATH = path.join(STUDY_ROOT, '.active-context.json');

export function getActiveContext() {
  return readJson(ACTIVE_CONTEXT_PATH, {
    course_id: null,
    nav_file: null,
    anchor: '',
    quote: '',
    image_path: '',
    updated_at: null,
  });
}

export function setActiveContext(patch = {}) {
  const prev = getActiveContext();
  const cid = patch.course_id !== undefined ? patch.course_id : patch.courseId;
  const nav = patch.nav_file !== undefined ? patch.nav_file : patch.navFile;
  const changedCourse = cid !== undefined && cid !== prev.course_id;
  const changedDoc = changedCourse || (nav !== undefined && nav !== prev.nav_file);
  const changedAnchor = changedDoc || (patch.anchor !== undefined && patch.anchor !== prev.anchor);
  const next = {
    course_id: cid !== undefined ? cid : prev.course_id,
    nav_file: nav !== undefined ? nav : changedCourse ? null : prev.nav_file,
    anchor: patch.anchor !== undefined ? String(patch.anchor || '').trim() : changedDoc ? '' : prev.anchor,
    quote: patch.quote !== undefined ? String(patch.quote || '').trim() : changedAnchor ? '' : prev.quote,
    image_path: patch.image_path !== undefined ? String(patch.image_path || '').trim() : changedDoc ? '' : (prev.image_path || ''),
    updated_at: new Date().toISOString(),
  };
  writeJsonAtomic(ACTIVE_CONTEXT_PATH, next);
  return next;
}

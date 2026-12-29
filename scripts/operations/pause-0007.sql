CREATE TRIGGER pause_0007_create BEFORE INSERT ON projects BEGIN SELECT RAISE(ABORT, 'Project saves temporarily paused'); END;
CREATE TRIGGER pause_0007_update BEFORE UPDATE OF revision ON projects BEGIN SELECT RAISE(ABORT, 'Project saves temporarily paused'); END;

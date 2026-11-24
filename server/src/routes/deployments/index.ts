import { Router } from 'express';
import governanceRouter from './governance';
import auditRouter from './audit';
import manifestsRouter from './manifests';
import crudRouter from './crud';

const router = Router();

router.use(governanceRouter);
router.use(auditRouter);
router.use(manifestsRouter);
router.use(crudRouter);

export default router;

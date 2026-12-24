import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:tls';
import { relayScanner, watchScanner } from '@/scanner/host';
import { config } from '@/config/env';
import {
  pingScanner,
  scanStudentDocument,
} from '@/modules/students/verifications/student-verification-antivirus';
import { jpeg, png, schoolPdf } from '@root/tests/students/document-fixtures';

// Generate independent self-signed test identities in memory, never in the repo.
function identity(name: string) {
  const pem = execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=' + name,
      '-addext',
      'subjectAltName=DNS:' + name,
      '-keyout',
      '-',
      '-out',
      '-',
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  return {
    key: pem.match(
      /-----BEGIN PRIVATE KEY-----[^]+?-----END PRIVATE KEY-----/,
    )![0],
    cert: pem.match(
      /-----BEGIN CERTIFICATE-----[^]+?-----END CERTIFICATE-----/,
    )![0],
  };
}

const check = process.env.TEST_CLAMAV === 'true' ? it : it.skip;

check(
  'scans a synthetic document locally and through an authenticated TLS gateway',
  async () => {
    const document = schoolPdf();
    const scanner = identity('localhost');
    const client = identity('api.test');
    let accepted = 0;
    const watch = watchScanner('prod', jest.fn());
    const activity = jest.spyOn(watch, 'begin');
    const gateway = createServer(
      {
        ...scanner,
        ca: client.cert,
        requestCert: true,
        rejectUnauthorized: true,
      },
      (socket) => {
        accepted++;
        relayScanner(socket, watch);
      },
    );
    try {
      gateway.listen(0, 'localhost');
      await once(gateway, 'listening');
      const address = gateway.address();
      if (!address || typeof address === 'string')
        throw new Error('Missing test gateway');
      jest.replaceProperty(config, 'clamavPort', '3310');
      jest.replaceProperty(config, 'clamavHost', '');
      jest.replaceProperty(config, 'clamavCa', '');
      jest.replaceProperty(config, 'clamavCert', '');
      jest.replaceProperty(config, 'clamavKey', '');
      await expect(scanStudentDocument(document)).resolves.toBe('CLEAN');

      jest.replaceProperty(config, 'nodeEnv', 'production');
      config.clamavHost = 'localhost';
      config.clamavPort = String(address.port);
      config.clamavKey = client.key;
      config.clamavCert = client.cert;
      config.clamavCa = client.cert;
      await expect(scanStudentDocument(document)).resolves.toBe('UNAVAILABLE');
      expect(accepted).toBe(0);
      config.clamavCa = scanner.cert;
      const unknownClient = identity('other.test');
      config.clamavCert = unknownClient.cert;
      config.clamavKey = unknownClient.key;
      await expect(scanStudentDocument(document)).resolves.toBe('UNAVAILABLE');
      expect(accepted).toBe(0);
      config.clamavCert = client.cert;
      config.clamavKey = client.key;
      await expect(pingScanner(false)).resolves.toBe(true);
      expect(activity).not.toHaveBeenCalled();
      await expect(pingScanner(true)).resolves.toBe(true);
      expect(activity).toHaveBeenCalledTimes(1);
      for (const file of [document, jpeg, png]) {
        await expect(scanStudentDocument(file)).resolves.toBe('CLEAN');
      }
      expect(accepted).toBe(5);
      expect(activity).toHaveBeenCalledTimes(4);
    } finally {
      jest.restoreAllMocks();
      watch.close();
      await new Promise<void>((resolve) => gateway.close(() => resolve()));
    }
  },
  45000,
);

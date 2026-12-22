<?php

// Lets the shared behaviour tests use this SDK: one JSON command per line, one answer per line.
declare(strict_types=1);

use Hirz\Hirz;
use Hirz\HirzError;

require __DIR__ . '/src/HirzError.php';
require __DIR__ . '/src/Hirz.php';

$client = null;
$changes = [];
while (($line = fgets(STDIN)) !== false) {
    $it = json_decode($line, true);
    try {
        $answer = [];
        switch ($it['do']) {
            case 'open':
                $client = new Hirz($it['url'], $it['token'], $it['project'], $it['environment'], refreshSeconds: $it['refreshSeconds'], staleSeconds: $it['staleSeconds']);
                break;
            case 'get':
                $answer = ['value' => $client->get($it['name'])];
                break;
            case 'many':
                $answer = ['values' => array_map(fn () => $client->get($it['name']), range(1, $it['times']))];
                break;
            case 'all':
                $answer = ['values' => $client->all()];
                break;
            case 'set':
                $client->set($it['values'], $it['message']);
                break;
            case 'delete':
                $client->delete($it['names']);
                break;
            case 'listen':
                $client->onChange(function (array $names) use (&$changes): void {
                    $changes[] = $names;
                });
                break;
            case 'changes':
                $client->refresh();
                $answer = ['changes' => $changes];
                break;
            case 'show':
                ob_start();
                var_dump($client);
                print_r($client);
                $answer = ['text' => $client . ob_get_clean()];
                break;
            case 'call':
                $answer = ['answer' => $client->call($it['method'], $it['path'], $it['body'] ?? null)];
                break;
            case 'close':
                $client->close();
        }
    } catch (HirzError $error) {
        $answer = ['error' => ['status' => $error->status, 'code' => $error->errorCode, 'message' => $error->getMessage()]];
    } catch (InvalidArgumentException $error) {
        $answer = ['error' => ['status' => 0, 'code' => 'wrong_use', 'message' => $error->getMessage()]];
    }
    echo json_encode($answer, JSON_THROW_ON_ERROR | JSON_FORCE_OBJECT * (int) ($answer === [])), "\n";
}

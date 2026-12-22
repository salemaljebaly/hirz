<?php

declare(strict_types=1);

namespace Hirz;

/**
 * Secrets of one Hirz environment, kept in memory and read again when they get
 * old. While the server is down the last values are used. PHP forgets its
 * memory after each web request, so start the server with `hirz run` there and
 * use this class in workers and scripts.
 */
final class Hirz
{
    private const LOCAL = ['localhost', '127.0.0.1', '[::1]'];

    private readonly string $url;
    private readonly string|\Closure $token;
    private readonly string $project;
    private readonly string $environment;
    private readonly string $path;
    /** @var array{values: array<string, string>, hidden: array<string, true>, etag: string, readAt: float}|null */
    private ?array $held = null;
    private float $next = 0;
    /** @var array<int, \Closure(list<string>): void> */
    private array $listeners = [];

    /** @param string|(\Closure(bool): string)|null $token A token, or a function that gives one. It gets true when the last one was refused. */
    public function __construct(
        ?string $url = null,
        #[\SensitiveParameter] string|\Closure|null $token = null,
        ?string $project = null,
        ?string $environment = null,
        ?string $path = null,
        private readonly float $refreshSeconds = 60,
        private readonly float $staleSeconds = 86_400,
        private readonly float $timeoutSeconds = 10,
    ) {
        $parts = parse_url(self::need($url, 'the address of the server', 'HIRZ_URL'));
        if (!is_array($parts) || !isset($parts['host']) || !in_array($parts['scheme'] ?? '', ['http', 'https'], true)) {
            throw new \InvalidArgumentException('The address of the server has to start with https://.');
        }
        if ($parts['scheme'] !== 'https' && !in_array($parts['host'], self::LOCAL, true) && getenv('HIRZ_ALLOW_HTTP') !== '1') {
            throw new \InvalidArgumentException("{$parts['host']} is not encrypted. Use https, or set HIRZ_ALLOW_HTTP=1 on a network you trust.");
        }
        $this->url = "{$parts['scheme']}://{$parts['host']}" . (isset($parts['port']) ? ":{$parts['port']}" : '');
        $this->token = $token ?: self::need(null, 'a token', 'HIRZ_TOKEN');
        $this->project = self::need($project, 'a project', 'HIRZ_PROJECT');
        $this->environment = self::need($environment, 'an environment', 'HIRZ_ENVIRONMENT');
        $this->path = $path ?: (getenv('HIRZ_PATH') ?: '/');
    }

    public function get(string $name): string
    {
        $held = $this->fresh();
        if (isset($held['hidden'][$name])) {
            throw new HirzError(403, 'not_allowed', "You may see that $name exists, but not its value.");
        }

        return $held['values'][$name] ?? throw new HirzError(404, 'not_found', "There is no secret $name in $this->environment $this->path.");
    }

    /** @return array<string, string> */
    public function all(): array
    {
        return $this->fresh()['values'];
    }

    /**
     * Writes in one commit. The new values are read back on the next use.
     *
     * @param array<string, string> $values
     */
    public function set(#[\SensitiveParameter] array $values, string $message = ''): void
    {
        $secrets = [];
        foreach ($values as $name => $value) {
            $secrets[] = ['name' => (string) $name, 'value' => $value];
        }
        $this->write('secrets', ['secrets' => $secrets, 'message' => $message]);
    }

    /** @param list<string> $names */
    public function delete(array $names, string $message = ''): void
    {
        $this->write('secrets/delete', ['names' => $names, 'message' => $message]);
    }

    /**
     * Calls you with the changed names, never the values, when a later read finds them. PHP has no second
     * thread, so a long-running worker calls `refresh` in its own loop.
     *
     * @param \Closure(list<string>): void $listener
     * @return \Closure(): void what stops it
     */
    public function onChange(\Closure $listener): \Closure
    {
        $this->fresh();
        $this->listeners[] = $listener;
        $id = array_key_last($this->listeners);

        return function () use ($id): void {
            unset($this->listeners[$id]);
        };
    }

    /** Reads the values again if they are old. */
    public function refresh(): void
    {
        $this->fresh();
    }

    /** Any other route of the API, like `call('GET', '/v1/projects')`. */
    public function call(string $method, string $path, #[\SensitiveParameter] mixed $body = null): mixed
    {
        $headers = $method === 'GET' ? [] : ['idempotency-key' => bin2hex(random_bytes(16))];

        return $this->authorized($method, $path, $headers, $body, 3)[1];
    }

    /** Forgets the values. */
    public function close(): void
    {
        $this->listeners = [];
        $this->held = null;
    }

    public function __toString(): string
    {
        return "Hirz($this->url, $this->project, $this->environment, $this->path)";
    }

    /** What `var_dump` shows: never a token or a value. */
    public function __debugInfo(): array
    {
        return ['client' => (string) $this];
    }

    public function __serialize(): array
    {
        throw new \LogicException('A Hirz client holds secrets and is not written to disk.');
    }

    private static function need(?string $value, string $what, string $name): string
    {
        return $value ?: (getenv($name) ?: throw new \InvalidArgumentException("Hirz needs $what: pass it, or set $name."));
    }

    private static function now(): float
    {
        return hrtime(true) / 1e9;
    }

    private function fresh(): array
    {
        if ($this->held && self::now() < $this->next) {
            return $this->held;
        }
        $old = $this->held;
        $query = http_build_query(['environment' => $this->environment, 'path' => $this->path, 'reveal' => 'true', 'resolve' => 'true', 'personal' => 'true']);
        try {
            // With old values at hand there is no reason to keep the caller waiting.
            [$status, $answer] = $this->authorized('GET', $this->base() . "/secrets?$query", $old ? ['if-none-match' => "\"{$old['etag']}\""] : [], null, $old ? 1 : 3);
        } catch (HirzError $error) {
            if (!$error->mayPass()) {
                $this->held = null;
            }
            if (!$old || !$error->mayPass() || self::now() - $old['readAt'] > $this->staleSeconds) {
                throw $error;
            }
            $this->next = self::now() + min($this->refreshSeconds, 5);

            return $old;
        }
        $this->next = self::now() + $this->refreshSeconds;
        if ($old && $status === 304) {
            return $this->held = ['readAt' => self::now()] + $old;
        }
        $values = $hidden = [];
        foreach ($answer['items'] as ['name' => $name, 'value' => $value]) {
            if ($value === null) {
                $hidden[$name] = true;
            } else {
                $values[$name] = $value;
            }
        }
        $this->held = ['values' => $values, 'hidden' => $hidden, 'etag' => $answer['etag'], 'readAt' => self::now()];
        if ($old) {
            $changed = array_keys(array_diff_assoc($values, $old['values']) + array_diff_key($old['values'], $values));
            sort($changed);
            if ($changed) {
                foreach ($this->listeners as $listener) {
                    $listener($changed);
                }
            }
        }

        return $this->held;
    }

    private function base(): string
    {
        return '/v1/projects/' . rawurlencode($this->project);
    }

    private function write(string $route, #[\SensitiveParameter] array $body): void
    {
        // The same key on every try: a write that arrived twice happens once.
        $place = ['environment' => $this->environment, 'path' => $this->path];
        $this->authorized('POST', $this->base() . "/$route", ['idempotency-key' => bin2hex(random_bytes(16))], $place + $body, 3);
        $this->next = 0;
    }

    /** @return array{int, mixed} */
    private function authorized(string $method, string $path, array $headers, #[\SensitiveParameter] mixed $body, int $tries): array
    {
        for ($fresh = false; ; $fresh = true) {
            $token = $this->token instanceof \Closure ? ($this->token)($fresh) : $this->token;
            try {
                return $this->send($method, $path, ['authorization' => "Bearer $token"] + $headers, $body, $tries);
            } catch (HirzError $error) {
                if ($error->status !== 401 || $fresh || !$this->token instanceof \Closure) {
                    throw $error;
                }
            }
        }
    }

    /**
     * Tries again after what may pass by itself, and waits as long as the server asks, up to five seconds.
     *
     * @return array{int, mixed}
     */
    private function send(string $method, string $path, #[\SensitiveParameter] array $headers, #[\SensitiveParameter] mixed $body, int $tries): array
    {
        $headers += ['accept' => 'application/json', 'content-type' => 'application/json', 'user-agent' => 'hirz-sdk-php'];
        $lines = array_map(fn (string $name, string $value): string => "$name: $value", array_keys($headers), $headers);
        for ($attempt = 1; ; $attempt++) {
            $asked = 0.0;
            $request = curl_init($this->url . $path);
            curl_setopt_array($request, [
                CURLOPT_CUSTOMREQUEST => $method,
                CURLOPT_HTTPHEADER => $lines,
                CURLOPT_RETURNTRANSFER => true,
                // A redirect could carry the token to another server.
                CURLOPT_FOLLOWLOCATION => false,
                CURLOPT_TIMEOUT_MS => (int) ($this->timeoutSeconds * 1000),
                CURLOPT_HEADERFUNCTION => function ($_, string $line) use (&$asked): int {
                    if (preg_match('/^retry-after:\s*(\d+)/i', $line, $found)) {
                        $asked = (float) $found[1];
                    }

                    return strlen($line);
                },
            ] + ($body === null ? [] : [CURLOPT_POSTFIELDS => json_encode($body, JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE)]));
            $text = curl_exec($request);
            $status = $text === false ? 0 : curl_getinfo($request, CURLINFO_RESPONSE_CODE);
            if ($status === 304) {
                return [304, null];
            }
            $answer = $text === false ? null : json_decode($text, true);
            if ($status >= 200 && $status < 300 && $answer !== null) {
                return [$status, $answer];
            }
            if ($attempt === $tries || !in_array($status, [0, 429, 502, 503, 504], true)) {
                $error = $answer['error'] ?? [];
                throw $status === 0
                    ? new HirzError(0, 'unreachable', 'The server cannot be reached.')
                    : new HirzError($status, $error['code'] ?? 'failed', $error['message'] ?? "The server answered $status.", $error['details'] ?? [], $error['requestId'] ?? null);
            }
            usleep((int) (1e6 * ($asked > 0 ? min($asked, 5) : 0.2 * 2 ** ($attempt - 1) * (0.5 + mt_rand() / mt_getrandmax()))));
        }
    }
}

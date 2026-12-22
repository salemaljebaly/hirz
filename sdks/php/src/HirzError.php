<?php

declare(strict_types=1);

namespace Hirz;

/** `status` is 0 when the server could not be reached. `errorCode` never changes its meaning. */
final class HirzError extends \RuntimeException
{
    /** @param array<string, mixed> $details */
    public function __construct(
        public readonly int $status,
        public readonly string $errorCode,
        string $message,
        public readonly array $details = [],
        public readonly ?string $requestId = null,
    ) {
        parent::__construct($message);
    }

    public function mayPass(): bool
    {
        return $this->status === 0 || $this->status === 429 || $this->status >= 500;
    }
}

# Fast order execution: what is built, and the design for more

## Where the time goes

```
click -> your server -> broker -> exchange -> fill -> broker -> your server
         (ours)         (broker)  (exchange)
```

Only the first step is ours. The rest depends on the broker, the network and the price in the market, and no code here
can promise a fill time.

Every order to several accounts is timed. The message on the screen and the server log show:

- **Sent out in**: from the request reaching the server until the last account's order was on its way.
- **All replies in**: until the last broker answered.

## Measured on one computer, against a pretend broker that answers in 50 ms

| Accounts | Our part | All replies |
|---|---|---|
| 3 | about 5 ms | under 0.1 s |
| 50 | 3 to 8 ms | about 0.1 s |
| 1,000, `WARM_CONNECTIONS=1000` | 20 to 40 ms until the last order arrived | about 0.1 s |

The 1,000 account figure is when the order arrived at a receiver on the same computer. With nothing but the sending,
that computer needs 7 to 10 ms for 1,000 requests, so 5 ms cannot be reached on it. No encryption was used; a real
broker connection adds some work.

`WARM_CONNECTIONS=1000` means about 50 small requests a second to a broker while idle. Ask the broker before using it:
an address that is blocked cannot send an exit either.

A real broker is farther away, limits requests and may answer more slowly.

## What is built

- One server process in Rust; each account's order is its own task.
- Every account has its own connection to its broker, kept open for up to `WARM_CONNECTIONS` accounts per broker
  (50 unless set). Accounts beyond that share a pool and may have to make a connection when the order goes.
- The contract's name for each broker is worked out once per order.
- Fills and order changes come from each broker's live order stream.

## To get the lowest times

1. A server in Mumbai, on Linux, with the static IP registered at the brokers.
2. Watch **All replies in** for a few days and compare brokers.
3. Keep accounts that use a proxy few: the proxy adds a step to every order.

## Design for many more accounts (not built)

```
                 screen
                   |
              coordinator ---- database (accounts, orders, fills; secrets encrypted)
               /   |   \
          worker worker worker      each: about 500-1,000 accounts, its own static IP
             |      |      |
                 brokers
                   ^
          one market price service per exchange
```

- The coordinator takes one order and sends it to all workers at once over connections that stay open.
- Each worker is this Executor without the screen. If one stops, only its accounts are affected.
- Every order carries one id, so a retry cannot send it twice.
- Fills go back to the coordinator, which shows who is filled, partly filled or refused.

Before building it: SEBI and broker approval for trading other people's accounts, the brokers' partner access, and
their limits per IP address. Those decide how many workers are needed, so the numbers above are a starting guess.

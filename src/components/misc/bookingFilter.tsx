import {Flex , Input , Select ,Button } from "@chakra-ui/react"
import { useRouter } from "next/router"
import { useState } from "react"
import { blurOnWheel } from "@/lib/number-input"

type Props = {
    eventId: string
    initialFilters: { status?: string; date?: string; search?: string; amount?:string; minTickets?:string; checkedIn?: string; }
    /** False for a co-host without "Sales & revenue": no Min Amount filter (the server ignores it too). */
    showAmount?: boolean
}

export default function BookingFilters({ eventId, initialFilters, showAmount = true }: Props) {
    const router = useRouter()
    const [status, setStatus] = useState(initialFilters.status|| "")
    const [search, setSearch] = useState(initialFilters.search ||"")
    const [date ,setDate] = useState(initialFilters.date || "")
    const [amount, setAmount] = useState(initialFilters.amount ||"");
    const [minTickets, setMinTickets] = useState(initialFilters.minTickets || "");
    const [checkedIn, setCheckedIn] = useState(initialFilters.checkedIn || "");

    const applyFilters = () => {
        const params = new URLSearchParams()
        if (status) params.set("status", status);
        if (search) params.set("search", search.trim());
        if (date) params.set("date", date);
        if (amount && showAmount) params.set("amount", amount.trim());
        if (minTickets) params.set("minTickets", minTickets.trim());
        if (checkedIn) params.set("checkedIn", checkedIn);

        router.push(`/console/bookings/${eventId}?${params.toString()}`)
    }

    return (
    // Phones: search on its own row, the rest two to a row, Apply full width. The fixed pixel
    // widths below still rule from tablet up - every rule here sits in a max-width media query.
    // `!important` on width because each field sets its own `width` at the same specificity.
    <Flex
        gap={2}
        p={2}
        wrap="wrap"
        sx={{ "@media screen and (max-width: 47.99em)": {
            display: "grid",
            gridTemplateColumns: "1fr 1fr",
            padding: 0,
            "& > *": { width: "100% !important", minWidth: 0 },
            "& > :first-child, & > input[type=date], & > button": { gridColumn: "1 / -1" },
            "& input, & select": { fontSize: "16px", height: "44px" },
            "& > button": { height: "44px" },
        } }}
    >
            <Input placeholder="Name or Email" value={search} onChange={(e) => setSearch(e.target.value)} width="350px"/>
            {showAmount && (
            <Input
                placeholder="Min Amount"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                width="175px"
            />
            )}
            <Select placeholder="Status" value={status} onChange={(e) => setStatus(e.target.value)} width="150px" bg="#1a1a1a" color="white" borderColor="#444" _focus={{ borderColor: "#F79432" }} sx={{ option: { background: "#1a1a1a", color: "white" } }}>
                <option value="confirmed" style={{ background: "#1a1a1a", color: "white" }}>Confirmed</option>
                <option value="pending" style={{ background: "#1a1a1a", color: "white" }}>Pending</option>
                <option value="approved" style={{ background: "#1a1a1a", color: "white" }}>Approved</option>
                <option value="cancelled" style={{ background: "#1a1a1a", color: "white" }}>Cancelled</option>
                {/* No "Refunded" option: Jetzy issues no refunds, so BookingStatus.REFUNDED is
                    never written and the filter only ever returned an empty list. */}
                <option value="rejected" style={{ background: "#1a1a1a", color: "white" }}>Declined</option>
                <option value="failed" style={{ background: "#1a1a1a", color: "white" }}>Failed</option>
            </Select>
            <Select placeholder="Check-in Status" value={checkedIn} onChange={(e) => setCheckedIn(e.target.value)} width="175px" bg="#1a1a1a" color="white" borderColor="#444" _focus={{ borderColor: "#F79432" }} sx={{ option: { background: "#1a1a1a", color: "white" } }}>
                <option value="yes" style={{ background: "#1a1a1a", color: "white" }}>Checked In</option>
                <option value="no" style={{ background: "#1a1a1a", color: "white" }}>Not Checked In</option>
            </Select>
            <Input placeholder="Tickets (min)"
                type="number"
                onWheel={blurOnWheel}
                value={minTickets}
                onChange={(e) => setMinTickets(e.target.value)}
                width="175px"
            />
            <Input type="date" name="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                width="180px"
            />
        <Button colorScheme="blue" onClick={ applyFilters} height="40px" px={6} fontWeight="semibold">
            Apply
        </Button>
    </Flex>
    )
}

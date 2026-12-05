table 72001 Container
{
    fields
    {
        field(1; "Container No."; Code[20]) { }
        field(2; Slot; Code[10]) { }
        field(3; Kind; Text[30]) { }
    }

    keys
    {
        key(PK; "Container No.") { Clustered = true; }
    }
}
